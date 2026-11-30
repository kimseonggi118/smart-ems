const emergencyBedEndpoint = "https://apis.data.go.kr/B552657/ErmctInfoInqireService/getEmrrmRltmUsefulSckbdInfoInqire";
const hospitalIdsByRegion = {
    서울특별시: ["A1100038", "A1122381"],
    부산광역시: ["A1200110"],
    충청북도: ["A2302011"],
    대구광역시: ["A1300116"]
};

export async function loadDesignatedBurnBeds(env) {
    const rawKey = (env.EGEN_EMERGENCY_SERVICE_KEY || env.EGEN_SERVICE_KEY)?.trim();
    if (!rawKey) return { error: "emergency_beds_unconfigured" };

    const serviceKey = decodeURIComponent(rawKey).trim();
    const results = await Promise.allSettled(Object.entries(hospitalIdsByRegion).map(async ([region, ids]) => {
        const url = new URL(emergencyBedEndpoint);
        url.search = new URLSearchParams({ ServiceKey: serviceKey, STAGE1: region, pageNo: "1", numOfRows: "200" });
        const response = await fetch(url, { signal: AbortSignal.timeout(6500) });
        const xml = await response.text();
        const code = xml.match(/<(?:resultCode|returnReasonCode)>\s*(\d{2})\s*<\/(?:resultCode|returnReasonCode)>/)?.[1];
        if (!response.ok || !["00", "03"].includes(code)) return { code: code ?? String(response.status) };

        const beds = {};
        for (const [, item] of xml.matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/g)) {
            const id = item.match(/<hpid>\s*([A-Z]\d+)\s*<\/hpid>/)?.[1];
            const count = item.match(/<hvec>\s*(\d+)\s*<\/hvec>/)?.[1];
            if (ids.includes(id) && count !== undefined) beds[id] = Number(count);
        }
        return { beds };
    }));

    const completed = results.flatMap(result => result.status === "fulfilled" ? [result.value] : []);
    const sources = completed.filter(result => result.beds);
    if (!sources.length) {
        return { error: "emergency_beds_unavailable", upstreamCodes: [...new Set(completed.map(result => result.code).filter(Boolean))] };
    }

    return { beds: Object.assign({}, ...sources.map(result => result.beds)) };
}
