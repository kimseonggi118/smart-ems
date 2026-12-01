const liveOutreach = (() => {
    const panel = document.getElementById("outreachLive");
    const status = document.getElementById("outreachLiveStatus");
    const summary = document.getElementById("outreachLiveSummary");
    const rows = document.getElementById("outreachLiveRows");
    const field = document.getElementById("outreachLiveField");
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
    let active = false;
    let retry;
    let failures = 0;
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
        clearTimeout(retry);
        const previous = socket;
        socket = undefined;
        previous?.close();
        connected = false;
        settle();
        rows.replaceChildren();
        summary.textContent = "";
        field.textContent = "";
        feedback.textContent = "";
        update(token ? "연결 대기" : "공유 기능 연결 불가");
    }

    function mode(next) {
        if (role !== next) { disconnect(); failures = 0; }
        active = true;
        role = next;
        send.hidden = role !== "field" || !token;
        update(status.textContent);
        connect();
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
        receipt.textContent = message.fieldId ? "현장 " + message.fieldId : state;
        row.append(time, hospital, badge, reason, receipt);
        rows.prepend(row);
        if (rows.children.length > 30) rows.lastElementChild.remove();
        const prefix = message.fieldId ? "현장 " + message.fieldId + " · " : "";
        summary.textContent = prefix + message.hospital + " · " + labels[message.result] + " · " + state;
        return value => {
            receipt.textContent = value;
            if (rows.firstElementChild === row) {
                summary.textContent = message.hospital + " · " + labels[message.result] + " · " + value;
            }
        };
    }

    function retryConnection() {
        update("연결 끊김 · 재연결 중");
        const delay = Math.min(30000, 1000 * 2 ** Math.min(failures++, 5));
        retry = setTimeout(connect, delay + Math.random() * 500);
    }

    function connect() {
        if (!active || !token || socket) return;
        clearTimeout(retry);
        update("연결 중");
        let client;
        try { client = new WebSocket(endpoint, ["ems-outreach-v2", token, role]); }
        catch { retryConnection(); return; }
        socket = client;
        const timeout = setTimeout(() => client.close(), 8000);
        client.addEventListener("message", ({data}) => {
            if (socket !== client) return;
            let message;
            try { message = JSON.parse(data); } catch { return; }
            if (message.type === "presence") {
                clearTimeout(timeout);
                failures = 0;
                connected = message.connected;
                if (!connected) settle();
                field.textContent = message.fieldId ? "내 현장 " + message.fieldId : "";
                update(connected ? (role === "center" ? "현장 연결됨" : "센터 연결됨")
                    : (role === "center" ? "수신 대기 중" : "센터 미연결"));
            } else if (message.type === "result" && role === "center") {
                addRow(message, "현장에서 수신");
                if (client.readyState === WebSocket.OPEN) client.send(JSON.stringify({type:"ack", id:message.id}));
            } else if (message.type === "ack" || message.type === "failed") {
                pending.get(message.id)?.(message.type === "ack" ? "센터 수신 확인" : "전송 실패");
            }
        });
        client.addEventListener("close", event => {
            clearTimeout(timeout);
            if (socket !== client) return;
            disconnect();
            if (event.code === 1008) update("연결 만료 · 다시 로그인해 주세요");
            else if (active) retryConnection();
        });
    }

    window.addEventListener("pagehide", disconnect);
    window.addEventListener("pageshow", connect);
    window.addEventListener("online", connect);

    return {
        enable(value, loginUrl) {
            token = value;
            const url = new URL("/outreach-live", loginUrl);
            url.protocol = "wss:";
            endpoint = url.href;
            panel.hidden = !token;
            disconnect();
            send.hidden = true;
        },
        mode,
        disconnect() { active = false; disconnect(); },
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
