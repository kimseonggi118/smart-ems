import { DispatchRoom } from "./dispatch.mjs";

const encoder = new TextEncoder();
const roomPattern = /^[a-f0-9]{32}$/;
const statuses = new Set(["confirmed", "rejected", "pending", "unreachable"]);
const reasons = new Set(["병상 부족", "전문의 부재", "수술 및 시술 불가", "해당 질환 진료 불가", "사유 미고지", "기타"]);

const hex = bytes => Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, "0")).join("");

async function signingKey(env) {
    return crypto.subtle.importKey("raw", encoder.encode("ems-outreach-v1:" + env.LOGIN_PASSWORD), {name:"HMAC", hash:"SHA-256"}, false, ["sign", "verify"]);
}

export async function issueOutreachToken(env) {
    const expiry = String(Date.now() + 8 * 60 * 60 * 1000);
    const signature = await crypto.subtle.sign("HMAC", await signingKey(env), encoder.encode(expiry));
    return expiry + "." + hex(signature);
}

export async function connectOutreach(request, env) {
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") return new Response(null, {status: 426});
    const [protocol, token, role, extra] = (request.headers.get("Sec-WebSocket-Protocol") || "").split(/,\s*/);
    if (protocol !== "ems-outreach-v2" || extra || !["center","field"].includes(role)) {
        return new Response(null, {status: 400});
    }
    if (!env.LOGIN_PASSWORD || !env.OUTREACH_ROOMS) return new Response(null, {status: 503});
    const match = /^(\d{13})\.([a-f0-9]{64})$/.exec(token);
    if (!match || Date.now() >= Number(match[1]) ||
        !await crypto.subtle.verify("HMAC", await signingKey(env), Uint8Array.from(match[2].match(/../g), b=>parseInt(b,16)), encoder.encode(match[1]))) {
        return new Response(null, {status: 401});
    }
    return env.OUTREACH_ROOMS.getByName("hwaseong-live-v2").fetch("https://outreach.internal/socket", {
        headers: {Upgrade:"websocket", "Sec-WebSocket-Protocol":protocol, "X-Role":role, "X-Expiry":match[1]}
    });
}

const send = (socket, payload) => {
    if (socket?.readyState === 1) {
        try { socket.send(JSON.stringify(payload)); } catch { /* The peer disconnected. */ }
    }
};

export class OutreachRoom {
    clients = new Map();
    pending = new Map();

    broadcastPresence() {
        const peers = [...this.clients.values()];
        const counts = {center:0, field:0};
        for (const peer of peers) counts[peer.role]++;
        for (const [socket, peer] of this.clients) {
            send(socket, {type:"presence", connected:counts[peer.role === "center" ? "field" : "center"] > 0,
                fieldId:peer.fieldId});
        }
    }

    fetch(request) {
        if (new URL(request.url).pathname === "/dispatch") {
            this.dispatch ??= new DispatchRoom();
            return this.dispatch.fetch(request);
        }
        const role = request.headers.get("X-Role");
        const expiry = Number(request.headers.get("X-Expiry"));
        if (!["center","field"].includes(role) || !(expiry > Date.now())) return new Response(null,{status:400});
        if (this.clients.size >= 100) return new Response(null,{status:503});
        const pair = new WebSocketPair();
        const client = pair[0];
        const socket = pair[1];
        socket.accept();
        const peer = {role, fieldId:role === "field" ? crypto.randomUUID().slice(0,8) : undefined, lastSent:0};
        this.clients.set(socket, peer);
        const disconnect = () => {
            clearTimeout(expiryTimer);
            if (!this.clients.delete(socket)) return;
            for (const [id, item] of this.pending) {
                if (item.sender !== socket) continue;
                clearTimeout(item.timer);
                this.pending.delete(id);
            }
            this.broadcastPresence();
        };
        const expiryTimer = setTimeout(() => { disconnect(); socket.close(1008,"Login expired"); }, expiry - Date.now());
        socket.addEventListener("close", disconnect);
        socket.addEventListener("error", disconnect);
        socket.addEventListener("message", ({data}) => {
            if (!this.clients.has(socket) || typeof data !== "string" || data.length > 1024) return;
            let message;
            try { message = JSON.parse(data); } catch { return; }
            if (!message || typeof message.id !== "string" || !roomPattern.test(message.id)) return;
            if (role === "center" && message.type === "ack") {
                const item = this.pending.get(message.id);
                if (!item) return;
                clearTimeout(item.timer);
                this.pending.delete(message.id);
                send(item.sender,{type:"ack",id:message.id});
                return;
            }
            if (role !== "field" || message.type !== "result" || !statuses.has(message.result)
                || typeof message.hospital !== "string" || !message.hospital.trim() || message.hospital.length > 120
                || (message.result === "rejected" && !reasons.has(message.reason))) return;
            const now = Date.now();
            const centers = [...this.clients].filter(([target, entry]) => entry.role === "center" && target.readyState === 1);
            if (!centers.length || now - peer.lastSent < 300 || this.pending.has(message.id)) {
                send(socket,{type:"failed",id:message.id});
                return;
            }
            peer.lastSent = now;
            const timer = setTimeout(() => this.pending.delete(message.id), 6000);
            this.pending.set(message.id,{sender:socket,timer});
            const payload = {type:"result", id:message.id, hospital:message.hospital.trim(), result:message.result,
                reason:message.result === "rejected" ? message.reason : "", time:now, fieldId:peer.fieldId};
            for (const [target] of centers) send(target,payload);
        });
        this.broadcastPresence();
        return new Response(null,{status:101,webSocket:client,headers:{"Sec-WebSocket-Protocol":"ems-outreach-v2"}});
    }
}
