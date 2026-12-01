const liveOutreach = (() => {
    const panel = document.getElementById("outreachLive");
    const status = document.getElementById("outreachLiveStatus");
    const summary = document.getElementById("outreachLiveSummary");
    const rows = document.getElementById("outreachLiveRows");
    const form = document.getElementById("outreachLiveConnect");
    const code = document.getElementById("outreachLiveCode");
    const copy = document.getElementById("outreachLiveCopy");
    const start = document.getElementById("outreachLiveStart");
    const stop = document.getElementById("outreachLiveStop");
    const send = document.getElementById("outreachLiveSend");
    const feedback = document.getElementById("outreachLiveFeedback");
    const labels = {confirmed:"수용 확정", rejected:"수용 거절", pending:"회신 대기", unreachable:"연락 불가"};
    const clock = new Intl.DateTimeFormat("ko-KR", {timeZone:"Asia/Seoul", hour:"2-digit", minute:"2-digit", hourCycle:"h23"});
    const pending = new Map();
    let token;
    let endpoint;
    let role = "center";
    let socket;
    let connected = false;
    let generation = 0;
    const key = () => crypto.randomUUID().replaceAll("-", "");

    function update(value) {
        status.textContent = value;
        send.disabled = role !== "field" || !connected;
    }

    function settle() {
        for (const finish of pending.values()) finish("수신 확인 안 됨");
        pending.clear();
    }

    function disconnect() {
        generation++;
        const previous = socket;
        socket = undefined;
        previous?.close();
        connected = false;
        settle();
        rows.replaceChildren();
        summary.textContent = "";
        code.value = "";
        copy.hidden = true;
        stop.hidden = true;
        start.hidden = false;
        start.disabled = !token;
        code.disabled = false;
        feedback.textContent = "";
        update(token ? "연결 대기" : "공유 기능 연결 불가");
    }

    function mode(next) {
        if (role !== next) disconnect();
        role = next;
        code.readOnly = role === "center";
        code.hidden = role === "center" && !code.value;
        code.required = role === "field";
        start.textContent = role === "center" ? "이송 건 열기" : "이송 건 참여";
        send.hidden = role !== "field" || !token;
        update(status.textContent);
    }

    function addRow(message, state) {
        const row = document.createElement("li");
        const time = document.createElement("time");
        time.textContent = clock.format(message.time);
        const hospital = document.createElement("strong");
        hospital.textContent = message.hospital;
        const badge = document.createElement("span");
        badge.className = "outreach-badge";
        badge.dataset.status = message.result;
        badge.textContent = labels[message.result];
        const reason = document.createElement("span");
        reason.textContent = message.reason;
        const receipt = document.createElement("small");
        receipt.textContent = state;
        row.append(time, hospital, badge, reason, receipt);
        rows.prepend(row);
        if (rows.children.length > 30) rows.lastElementChild.remove();
        summary.textContent = message.hospital + " · " + labels[message.result] + " · " + state;
        return value => {
            receipt.textContent = value;
            if (rows.firstElementChild === row) {
                summary.textContent = message.hospital + " · " + labels[message.result] + " · " + value;
            }
        };
    }

    form.addEventListener("submit", async event => {
        event.preventDefault();
        if (!token || socket || start.disabled) return;
        const attempt = ++generation;
        start.disabled = true;
        update("연결 중");
        try {
            const secret = role === "center" ? key() : code.value.trim().toLowerCase();
            if (role === "center") {
                const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(secret));
                if (attempt !== generation) return;
                code.value = Array.from(new Uint8Array(digest).slice(0,16), b=>b.toString(16).padStart(2,"0")).join("");
            }
            const client = new WebSocket(endpoint, ["ems-outreach-v1", token, role, secret]);
            socket = client;
            stop.hidden = false;
            start.hidden = true;
            code.disabled = role === "field";
            const timeout = setTimeout(() => client.close(), 8000);
            client.addEventListener("open", () => clearTimeout(timeout));
            client.addEventListener("message", ({data}) => {
                if (socket !== client) return;
                let message;
                try { message = JSON.parse(data); } catch { return; }
                if (message.type === "presence") {
                    connected = message.connected;
                    if (!connected) settle();
                    code.hidden = false;
                    copy.hidden = role !== "center";
                    update(connected ? (role === "center" ? "현장 연결됨" : "센터 연결됨") : "현장 연결 대기");
                } else if (message.type === "result" && role === "center") {
                    addRow(message, "현장에서 수신");
                    client.send(JSON.stringify({type:"ack", id:message.id}));
                } else if (message.type === "ack" || message.type === "failed") {
                    pending.get(message.id)?.(message.type === "ack" ? "센터 수신 확인" : "전송 실패");
                }
            });
            client.addEventListener("close", () => {
                clearTimeout(timeout);
                if (socket !== client) return;
                disconnect();
                mode(role);
                update("연결 종료 · 다시 연결해 주세요");
            });
        } catch {
            if (attempt !== generation) return;
            disconnect();
            mode(role);
            update("연결 실패 · 다시 시도해 주세요");
        }
    });

    stop.addEventListener("click", () => { disconnect(); mode(role); });
    copy.addEventListener("click", async () => {
        try { await navigator.clipboard.writeText(code.value); update(connected ? "현장 연결됨" : "코드 복사됨 · 현장 연결 대기"); }
        catch { code.select(); }
    });
    window.addEventListener("pagehide", () => { disconnect(); mode(role); });

    return {
        enable(value, loginUrl) {
            token = value;
            const url = new URL("/outreach-live", loginUrl);
            url.protocol = "wss:";
            endpoint = url.href;
            panel.hidden = !token;
            disconnect();
            mode(role);
        },
        mode,
        disconnect() { disconnect(); mode(role); },
        send(hospital, result, reason) {
            if (role !== "field" || !connected || socket?.readyState !== WebSocket.OPEN) return false;
            const id = key();
            const finishRow = addRow({hospital, result, reason, time:Date.now()}, "수신 확인 대기");
            const finish = value => {
                clearTimeout(timeout);
                pending.delete(id);
                finishRow(value);
            };
            const timeout = setTimeout(() => finish("수신 확인 안 됨"), 6000);
            pending.set(id, finish);
            try { socket.send(JSON.stringify({type:"result", id, hospital, result, reason})); }
            catch { finish("전송 실패"); }
            return true;
        }
    };
})();
