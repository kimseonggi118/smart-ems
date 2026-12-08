import { connectDispatch, dispatchAccount, issueDispatchToken, resetDispatch, stations } from "./dispatch.mjs";
import { connectOutreach, issueOutreachToken } from "./outreach-live.mjs";
export { OutreachRoom } from "./outreach-live.mjs";
import { handleHospitalSearch } from "./hospital-search.mjs";

const hwaseongGiheungMou = ["아주대학교병원", "한림대학교동탄성심병원"];
const cheonanOnyangMou = [
    "순천향대학교병원", "순천향대학교천안병원", "순천향대학교부속천안병원",
    "단국대학교병원", "단국대학교의과대학부속병원",
    "천안의료원", "충청남도천안의료원",
    "아산충무병원", "천안충무병원"
];
const mouHospitalsByStation = {
    hwaseong: hwaseongGiheungMou,
    giheung: hwaseongGiheungMou,
    cheonan: cheonanOnyangMou,
    onyang: cheonanOnyangMou
};

const encoder = new TextEncoder();

async function matchesCredentials(expectedUsername, expectedPassword, username, password) {
    const digest = value => crypto.subtle.digest("SHA-256", encoder.encode(value));
    const [expected, received] = await Promise.all([
        digest(JSON.stringify([expectedUsername, expectedPassword])),
        digest(JSON.stringify([username, password]))
    ]);
    const expectedBytes = new Uint8Array(expected);
    const receivedBytes = new Uint8Array(received);
    let difference = 0;
    for (let index = 0; index < expectedBytes.length; index++) {
        difference |= expectedBytes[index] ^ receivedBytes[index];
    }
    return difference === 0;
}

export default {
    async fetch(request, env) {
        if (request.headers.get("Origin") !== env.APP_ORIGIN) {
            return new Response(null, { status: 403 });
        }

        const headers = {
            "Access-Control-Allow-Origin": env.APP_ORIGIN,
            "Cache-Control": "no-store",
            Vary: "Origin"
        };
        const json = (body, status) => Response.json(body, { status, headers });
        const url = new URL(request.url);
        if (url.pathname === "/dispatch-reset") return resetDispatch(request, env, headers);
        if (url.pathname === "/dispatch-live") return connectDispatch(request, env);
        if (url.pathname === "/outreach-live") return connectOutreach(request, env);
        if (url.pathname === "/hospital-search" || url.pathname === "/hospital-route") {
            return handleHospitalSearch(request, env, headers, url);
        }
        if (url.pathname !== "/login") {
            return json({}, 404);
        }
        if (request.method === "OPTIONS") {
            return new Response(null, {
                status: 204,
                headers: {
                    ...headers,
                    "Access-Control-Allow-Methods": "POST",
                    "Access-Control-Allow-Headers": "Content-Type"
                }
            });
        }
        if (request.method !== "POST") {
            return json({}, 405);
        }
        if (!env.LOGIN_USERNAME || !env.LOGIN_PASSWORD || !env.LOGIN_LIMIT) {
            return json({}, 503);
        }

        const clientIp = request.headers.get("CF-Connecting-IP") || "unknown";
        const { success } = await env.LOGIN_LIMIT.limit({ key: clientIp });
        if (!success) {
            return json({}, 429);
        }

        const input = await request.json().catch(() => null);
        if (typeof input?.username !== "string" || typeof input?.password !== "string" ||
            input.username.length > 128 || input.password.length > 128) {
            return json({}, 400);
        }

        const username = input.username.trim().toLowerCase();
        const configured = dispatchAccount(env, username);
        const legacy = await matchesCredentials(env.LOGIN_USERNAME, env.LOGIN_PASSWORD, username, input.password);
        const authorized = configured && await matchesCredentials(username, configured.password, username, input.password);
        if (!legacy && !authorized) return json({}, 401);

        const station = legacy ? "hwaseong" : configured.station;
        const canDispatch = env.DISPATCH_SIGNING_KEY && env.DISPATCH_ACCOUNTS && env.OUTREACH_ROOMS;
        const outreachToken = station === "hwaseong" && env.OUTREACH_ROOMS ? await issueOutreachToken(env) : null;
        const workplaces = await Promise.all((legacy ? [...stations] : [station]).map(async workplace => ({
            station: workplace,
            dispatchToken: canDispatch ? await issueDispatchToken(env, workplace) : null,
            outreachToken: workplace === "hwaseong" ? outreachToken : null,
            mouHospitalNames: mouHospitalsByStation[workplace] ?? []
        })));
        return json({
            authenticated: true,
            ...workplaces[0],
            workplaces
        }, 200);
    }
};
