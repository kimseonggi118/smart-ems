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
    const [protocol, token, role, code, extra] = (request.headers.get("Sec-WebSocket-Protocol") || "").split(/,\s*/);
    if (protocol !== "ems-outreach-v1" || extra || !roomPattern.test(code) || !["center","field"].includes(role)) {
        return new Response(null, {status: 400});
    }
    if (!env.LOGIN_PASSWORD || !env.OUTREACH_ROOMS) return new Response(null, {status: 503});
    const match = /^(\d{13})\.([a-f0-9]{64})$/.exec(token);
    if (!match || Date.now() >= Number(match[1]) ||
        !await crypto.subtle.verify("HMAC", await signingKey(env), Uint8Array.from(match[2].match(/../g), b=>parseInt(b,16)), encoder.encode(match[1]))) {
        return new Response(null, {status: 401});
    }
    const room = role === "center" ? hex(await crypto.subtle.digest("SHA-256", encoder.encode(code))).slice(0,32) : code;
    return env.OUTREACH_ROOMS.getByName(room).fetch("https://outreach.internal/socket", {
        headers: {"X-Role": role, "X-Expiry": match[1]}
    });
}

const send = (socket, payload) => {
    if (socket?.readyState === 1) socket.send(JSON.stringify(payload));
};

export class OutreachRoom {
    sockets = new Map();

    fetch(request) {
        const role = request.headers.get("X-Role");
        if (!["center","field"].includes(role)) return new Response(null, {status: 400});
        const peerRole = role === "center" ? "field" : "center";
        const pair = new WebSocketPair();
        const client = pair[0];
        const socket = pair[1];
        socket.accept();
        if (this.sockets.has(role) || (role === "field" && !this.sockets.has("center"))) {
            send(socket, {type:"unavailable"});
            socket.close(1008, "Room unavailable");
            return new Response(null, {status:101, webSocket:client, headers:{"Sec-WebSocket-Protocol":"ems-outreach-v1"}});
        }

        this.sockets.set(role, socket);
        const disconnect = () => {
            clearTimeout(expiryTimer);
            if (this.sockets.get(role) !== socket) return;
            this.sockets.delete(role);
            const peer = this.sockets.get(peerRole);
            send(peer, {type:"presence", connected:false});
            if (role === "center") peer?.close(1000, "Center left");
        };
        const expiryTimer = setTimeout(() => {
            disconnect();
            socket.close(1008, "Login expired");
        }, Math.max(0, Number(request.headers.get("X-Expiry")) - Date.now()));
        socket.addEventListener("close", disconnect);
        socket.addEventListener("error", disconnect);
        let lastSent = 0;
        socket.addEventListener("message", ({data}) => {
            if (this.sockets.get(role) !== socket || typeof data !== "string" || data.length > 1024) return;
            let message;
            try { message = JSON.parse(data); } catch { return; }
            if (!message || !roomPattern.test(message.id || "")) return;
            const peer = this.sockets.get(peerRole);
            if (role === "center" && message.type === "ack") {
                send(peer, {type:"ack", id:message.id});
                return;
            }
            if (role !== "field" || message.type !== "result" || !statuses.has(message.result)
                || typeof message.hospital !== "string" || !message.hospital.trim() || message.hospital.length > 120
                || (message.result === "rejected" && !reasons.has(message.reason))) return;
            const now = Date.now();
            if (peer?.readyState !== 1 || now - lastSent < 300) {
                send(socket, {type:"failed", id:message.id});
                return;
            }
            lastSent = now;
            send(peer, {type:"result", id:message.id, hospital:message.hospital.trim(), result:message.result,
                reason:message.result === "rejected" ? message.reason : "", time:now});
        });
        send(socket, {type:"presence", connected:this.sockets.has(peerRole)});
        send(this.sockets.get(peerRole), {type:"presence", connected:true});
        return new Response(null, {status:101, webSocket:client, headers:{"Sec-WebSocket-Protocol":"ems-outreach-v1"}});
    }
}
