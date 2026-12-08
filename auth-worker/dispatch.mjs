const encoder = new TextEncoder();
const lifetime = 8 * 60 * 60 * 1000;
export const stations = new Set(["hwaseong", "giheung", "pyeongtaek1", "pyeongtaek2", "pyeongtaek3", "cheonan", "onyang"]);
const stages = new Set(["active", "outreach", "transport"]);
const results = new Set(["confirmed", "rejected", "pending", "unreachable"]);
const symptoms = new Set(["화상", "외상", "심뇌혈관", "일반", "화학방사선"]);
const reasons = new Set(["병상 부족", "전문의 부재", "수술 및 시술 불가", "해당 질환 진료 불가", "사유 미고지", "기타"]);

export function dispatchAccount(env, username) {
    if (!env.DISPATCH_SIGNING_KEY || !env.DISPATCH_ACCOUNTS) return null;
    try {
        const accounts = JSON.parse(env.DISPATCH_ACCOUNTS);
        const account = Object.hasOwn(accounts, username) ? accounts[username] : null;
        if (typeof account?.password === "string" && account.password &&
            (account.station === "integrated" || stations.has(account.station))) return account;
    } catch { /* Invalid account configuration. */ }
    return null;
}

const key = env => crypto.subtle.importKey("raw", encoder.encode(env.DISPATCH_SIGNING_KEY),
    {name: "HMAC", hash: "SHA-256"}, false, ["sign", "verify"]);

export async function issueDispatchToken(env, station) {
    const claims = station + "." + (Date.now() + lifetime);
    const signature = await crypto.subtle.sign("HMAC", await key(env), encoder.encode(claims));
    return claims + "." + Array.from(new Uint8Array(signature), byte => byte.toString(16).padStart(2, "0")).join("");
}

export async function connectDispatch(request, env) {
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") return new Response(null, {status: 426});
    if (!env.DISPATCH_SIGNING_KEY || !env.OUTREACH_ROOMS) return new Response(null, {status: 503});
    const [protocol, token, extra] = (request.headers.get("Sec-WebSocket-Protocol") || "").split(/,\s*/);
    if (protocol !== "ems-dispatch-v1" || extra) return new Response(null, {status: 401});
    const match = await verifyDispatchToken(env, token);
    if (!match) return new Response(null, {status: 401});
    return env.OUTREACH_ROOMS.getByName("integrated-dispatch-v1").fetch("https://outreach.internal/dispatch", {
        headers: {Upgrade: "websocket", "Sec-WebSocket-Protocol": protocol,
            "X-Station": match[1], "X-Expiry": match[2]}
    });
}

async function verifyDispatchToken(env, token) {
    const match = /^(\w+)\.(\d{13})\.([a-f0-9]{64})$/.exec(token);
    if (!match || (match[1] !== "integrated" && !stations.has(match[1])) || Number(match[2]) <= Date.now()) return null;
    const signature = Uint8Array.from(match[3].match(/../g), part => parseInt(part, 16));
    return await crypto.subtle.verify("HMAC", await key(env), signature, encoder.encode(match[1] + "." + match[2]))
        ? match : null;
}

const validId = id => typeof id === "string" && /^[a-f0-9-]{36}$/.test(id);

export async function resetDispatch(request, env, headers) {
    if (request.method === "OPTIONS") return new Response(null, {status:204, headers:{
        ...headers, "Access-Control-Allow-Methods":"POST", "Access-Control-Allow-Headers":"Authorization, Content-Type"
    }});
    if (request.method !== "POST") return new Response(null, {status:405, headers});
    if (!env.DISPATCH_SIGNING_KEY || !env.OUTREACH_ROOMS) return new Response(null, {status:503, headers});
    const token = request.headers.get("Authorization")?.match(/^Bearer (.+)$/)?.[1];
    const claims = await verifyDispatchToken(env, token);
    if (claims?.[1] !== "integrated") return new Response(null, {status:403, headers});
    const input = await request.json().catch(() => null);
    if (!validId(input?.id)) return new Response(null, {status:400, headers});
    const response = await env.OUTREACH_ROOMS.getByName("integrated-dispatch-v1").fetch("https://outreach.internal/dispatch", {
        method:"POST", headers:{"X-Station":claims[1], "X-Expiry":claims[2]}, body:input.id
    });
    return new Response(response.body, {status:response.status, headers});
}

export class DispatchRoom {
    clients = new Map();
    incidents = new Map();
    resetIncidents = new Map();

    send(socket, message) {
        try { socket.send(JSON.stringify(message)); } catch { /* Client disconnected. */ }
    }

    snapshot(socket) {
        this.send(socket, {type: "snapshot", incidents: [...this.incidents.values()].map(entry => entry.incident)});
    }

    broadcast() {
        for (const [socket, station] of this.clients) {
            if (station === "integrated") this.snapshot(socket);
        }
    }

    reset(id) {
        const previous = this.incidents.get(id);
        if (!previous) return;
        clearTimeout(previous.timer);
        this.incidents.delete(id);
        this.resetIncidents.set(id, previous.incident.station);
        setTimeout(() => this.resetIncidents.delete(id), lifetime);
        this.send(previous.sender, {type: "reset", id});
        this.broadcast();
    }

    receive(socket, station, data) {
        if (typeof data !== "string" || data.length > 4096) return;
        let input;
        try { input = JSON.parse(data); } catch { return; }
        if (!/^[a-f0-9-]{36}$/.test(input?.id ?? "")) return;
        const previous = this.incidents.get(input.id);
        if (station === "integrated") {
            if (input.type !== "reset") return;
            this.reset(input.id);
            this.send(socket, {type: "reset-complete", id: input.id});
            return;
        }
        if (previous && previous.incident.station !== station) return;
        if (input.type === "end") {
            if (previous) {
                clearTimeout(previous.timer);
                this.incidents.delete(input.id);
                this.broadcast();
            }
            this.send(socket, {type: "saved", id: input.id});
            return;
        }
        if (this.resetIncidents.has(input.id)) {
            if (this.resetIncidents.get(input.id) === station) this.send(socket, {type: "reset", id: input.id});
            return;
        }
        if (input.type !== "update" || !stages.has(input.stage) || (!previous && this.incidents.size >= 50)) {
            this.send(socket, {type: "rejected"});
            return;
        }
        const now = Date.now();
        const incident = {
            id: input.id, station, stage: input.stage, support: input.support === true,
            symptom: symptoms.has(input.symptom) ? input.symptom : "",
            started: previous?.incident.started ?? now, updated: now,
            vitals: {}, hospitals: [], history: previous?.incident.history.slice(-14) ?? []
        };
        const location = input.location;
        if (Number.isFinite(location?.lat) && Number.isFinite(location?.lon) &&
            location.lat >= 33 && location.lat <= 39 && location.lon >= 124 && location.lon <= 132) {
            incident.location = {lat: location.lat, lon: location.lon};
        }
        const vitals = input.vitals;
        if (["A", "V", "P", "U"].includes(vitals?.consciousness)) incident.vitals.consciousness = vitals.consciousness;
        for (const [field, max] of Object.entries({sbp: 400, dbp: 300, heartRate: 400, respRate: 200, spo2: 100})) {
            const value = vitals?.[field];
            if (Number.isInteger(value) && value >= 0 && value <= max) incident.vitals[field] = value;
        }
        if (Array.isArray(input.hospitals)) {
            for (const item of input.hospitals.slice(0, 12)) {
                if (typeof item?.hospital !== "string" || !item.hospital.trim() || item.hospital.length > 120 ||
                    !results.has(item.result)) continue;
                const old = previous?.incident.hospitals.find(entry => entry.hospital === item.hospital);
                const reason = item.result === "rejected" && reasons.has(item.reason) ? item.reason : "";
                incident.hospitals.push({hospital: item.hospital, result: item.result, reason,
                    time: old?.result === item.result && old.reason === reason ? old.time : now});
            }
        }
        if (!previous || previous.incident.stage !== incident.stage || previous.incident.support !== incident.support) {
            incident.history.push({time: now, stage: incident.stage, support: incident.support});
        }
        clearTimeout(previous?.timer);
        const timer = setTimeout(() => {
            this.incidents.delete(input.id);
            this.broadcast();
        }, lifetime);
        this.incidents.set(input.id, {incident, timer, sender: socket});
        this.send(socket, {type: "saved", id: input.id});
        this.broadcast();
    }

    async fetch(request) {
        const station = request.headers.get("X-Station");
        const expiry = Number(request.headers.get("X-Expiry"));
        if ((station !== "integrated" && !stations.has(station)) || !(expiry > Date.now())) return new Response(null, {status: 403});
        if (request.method === "POST") {
            if (station !== "integrated") return new Response(null, {status:403});
            const id = await request.text();
            if (!validId(id)) return new Response(null, {status:400});
            this.reset(id);
            return new Response(null, {status:204});
        }
        if (this.clients.size >= 100) return new Response(null, {status: 503});
        const pair = new WebSocketPair();
        const client = pair[0];
        const socket = pair[1];
        socket.accept();
        this.clients.set(socket, station);
        const timer = setTimeout(() => socket.close(1008, "Login expired"), expiry - Date.now());
        const disconnect = () => {
            clearTimeout(timer);
            this.clients.delete(socket);
        };
        socket.addEventListener("close", disconnect);
        socket.addEventListener("error", disconnect);
        socket.addEventListener("message", ({data}) => {
            if (this.clients.has(socket)) this.receive(socket, station, data);
        });
        if (station === "integrated") this.snapshot(socket);
        return new Response(null, {status: 101, webSocket: client, headers: {"Sec-WebSocket-Protocol": "ems-dispatch-v1"}});
    }
}
