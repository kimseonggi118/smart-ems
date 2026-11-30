import { loadDesignatedBurnBeds } from "./burn-beds.mjs";

const directoryEndpoint = "https://apis.data.go.kr/B552657/HsptlAsembySearchService/getHsptlMdcncListInfoInqire";
const routeEndpoint = "https://apis.openapi.sk.com/tmap/routes?version=1";

export async function handleHospitalSearch(request, env, headers, url) {
    const json = (body, status) => Response.json(body, { status, headers });
    if (request.method !== "GET") return json({}, 405);

    const clientIp = request.headers.get("CF-Connecting-IP") || "unknown";
    const { success } = await env.HOSPITAL_SEARCH_LIMIT.limit({ key: clientIp });
    if (!success) return json({}, 429);

    try {
        if (url.pathname === "/burn-bed-availability") {
            const result = await loadDesignatedBurnBeds(env);
            return json(result, result.error ? 502 : 200);
        }

        if (url.pathname === "/hospital-search") {
            const name = url.searchParams.get("name")?.trim();
            const page = Number(url.searchParams.get("page") ?? "1");
            if (!name || name.length > 100 || !Number.isSafeInteger(page) || page < 1) return json({}, 400);
            const rawKey = env.EGEN_SERVICE_KEY?.trim();
            if (!rawKey) return json({ error: "directory_unconfigured" }, 503);
            let serviceKey;
            try {
                serviceKey = decodeURIComponent(rawKey).trim();
            } catch {
                return json({ error: "directory_key_format" }, 503);
            }

            const upstream = new URL(directoryEndpoint);
            upstream.search = new URLSearchParams({
                ServiceKey: serviceKey,
                QN: name,
                pageNo: String(page),
                numOfRows: "5"
            });
            const response = await fetch(upstream, { signal: AbortSignal.timeout(8000) });
            const xml = await response.text();
            const resultCode = xml.match(/<(?:resultCode|returnReasonCode)>\s*(\d{2})\s*<\/(?:resultCode|returnReasonCode)>/)?.[1];
            if (!response.ok || !["00", "03"].includes(resultCode)) {
                return json({ error: "directory_upstream", upstreamStatus: response.status, resultCode }, 502);
            }
            return new Response(xml, {
                headers: { ...headers, "Content-Type": "application/xml; charset=utf-8" }
            });
        }

        const coordinate = key => {
            const value = url.searchParams.get(key);
            return value?.trim() ? Number(value) : NaN;
        };
        const startX = coordinate("startX");
        const startY = coordinate("startY");
        const endX = coordinate("endX");
        const endY = coordinate("endY");
        if (!(Math.abs(startX) <= 180 && Math.abs(endX) <= 180 &&
              Math.abs(startY) <= 90 && Math.abs(endY) <= 90)) return json({}, 400);
        if (!env.TMAP_APP_KEY) return json({ error: "route_unconfigured" }, 503);

        const response = await fetch(routeEndpoint, {
            method: "POST",
            headers: { appKey: env.TMAP_APP_KEY, "Content-Type": "application/json" },
            body: JSON.stringify({
                startX, startY, endX, endY,
                startName: "출발지", endName: "병원",
                reqCoordType: "WGS84GEO", resCoordType: "WGS84GEO"
            }),
            signal: AbortSignal.timeout(8000)
        });
        if (!response.ok) return json({}, 502);
        const { totalTime, totalDistance } = (await response.json()).features?.[0]?.properties ?? {};
        return Number.isFinite(totalTime) && totalTime >= 0
            ? json({ durationMinutes: Math.ceil(totalTime / 60), roadDistanceMeters: totalDistance }, 200)
            : json({}, 502);
    } catch {
        return json({}, 502);
    }
}
