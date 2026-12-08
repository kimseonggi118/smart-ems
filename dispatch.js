const dispatch = (() => {
    const stations = {hwaseong:"화성소방대", giheung:"기흥소방대", pyeongtaek1:"평택1소방대",
        pyeongtaek2:"평택2소방대", pyeongtaek3:"평택3소방대", cheonan:"천안소방대", onyang:"온양소방대"};
    const statuses = {active:"현장 활동", outreach:"병원 섭외 중", transport:"이송 중"};
    const results = {confirmed:"수용 확정", rejected:"수용 거절", pending:"회신 대기", unreachable:"연락 불가"};
    const clock = new Intl.DateTimeFormat("ko-KR", {timeZone:"Asia/Seoul", hour:"2-digit", minute:"2-digit", hourCycle:"h23"});
    const byId = id => document.getElementById(id);
    const panel = byId("dispatchPanel");
    const board = byId("dispatchBoard");
    const fieldStatus = byId("dispatchFieldStatus");
    const connection = byId("dispatchConnection");
    const reset = byId("dispatchReset");
    const resetStatus = byId("dispatchResetStatus");
    let station, token, endpoint, resetEndpoint, socket, retry, incident, ending, selected, publishTimer;
    let incidents = [];
    let resetPending = false;
    let open = false;
    let location = null;
    const hospitals = new Map();

    function node(tag, content, className) {
        const element = document.createElement(tag);
        element.textContent = content;
        if (className) element.className = className;
        return element;
    }

    function selectButton(item, text) {
        const button = node("button", text);
        button.type = "button";
        button.setAttribute("aria-pressed", String(item.id === selected));
        button.onclick = () => { selected = item.id; render(); };
        return button;
    }

    function render() {
        incidents.sort((a, b) => Number(b.support) - Number(a.support) || b.updated - a.updated);
        const item = incidents.find(entry => entry.id === selected) ?? incidents[0];
        selected = item?.id;
        reset.disabled = !selected || resetPending || socket?.readyState !== WebSocket.OPEN;
        byId("dispatchTotals").replaceChildren(...[
            ["전체 사업장", Object.keys(stations).length],
            ["진행 중 출동", incidents.length],
            ["병원 섭외 중", incidents.filter(entry => entry.stage === "outreach").length],
            ["이송 중", incidents.filter(entry => entry.stage === "transport").length],
            ["지원 요청", incidents.filter(entry => entry.support).length]
        ].map(([label, value]) => {
            const card = node("div", "", "dispatch-tile");
            card.append(node("span", label), node("strong", value));
            return card;
        }));
        byId("dispatchList").replaceChildren(...(incidents.length ? incidents.map(entry =>
            selectButton(entry, [stations[entry.station], statuses[entry.stage], entry.support && "지원 요청", clock.format(entry.started)]
                .filter(Boolean).join(" · "))) : [node("p", "진행 중인 출동이 없습니다.")]));
        byId("dispatchStations").replaceChildren(...Object.entries(stations).map(([key, name]) => {
            const count = incidents.filter(entry => entry.station === key).length;
            return node("div", name + " · " + (count ? "출동 " + count + "건" : "공유 중인 출동 없음"), "dispatch-tile");
        }));

        const map = byId("dispatchMap");
        map.replaceChildren();
        const located = incidents.filter(entry => entry.location);
        if (!located.length) map.append(node("p", "공유된 출동 위치가 없습니다."));
        else {
            const latitudes = located.map(entry => entry.location.lat);
            const longitudes = located.map(entry => entry.location.lon);
            const minLat = Math.min(...latitudes), minLon = Math.min(...longitudes);
            const latSpan = Math.max(...latitudes) - minLat || 0.01;
            const lonSpan = Math.max(...longitudes) - minLon || 0.01;
            for (const entry of located) {
                const point = selectButton(entry, stations[entry.station]);
                point.style.left = (located.length === 1 ? 50 : 18 + 64 * (entry.location.lon - minLon) / lonSpan) + "%";
                point.style.top = (located.length === 1 ? 50 : 82 - 64 * (entry.location.lat - minLat) / latSpan) + "%";
                map.append(point);
            }
        }
        const alerts = incidents.flatMap(entry => [
            ...entry.history.filter(event => event.support).slice(-1).filter(() => entry.support)
                .map(event => ({time:event.time, text:stations[entry.station] + " · 지원 요청"})),
            ...entry.hospitals.filter(row => ["confirmed", "pending"].includes(row.result))
                .map(row => ({time:row.time, text:stations[entry.station] + " · " + row.hospital + " · " + results[row.result]}))
        ]).sort((a, b) => b.time - a.time).slice(0, 5);
        byId("dispatchAlerts").replaceChildren(...(alerts.length ? alerts.map(alert =>
            node("p", clock.format(alert.time) + " · " + alert.text)) : [node("p", "표시할 알림이 없습니다.")]));
        const detail = byId("dispatchDetail");
        detail.replaceChildren();
        if (!item) {
            detail.append(node("p", "출동이 등록되면 상세 정보가 표시됩니다."));
            return;
        }
        const v = item.vitals;
        const vitals = [
            v.consciousness && "의식 " + v.consciousness,
            v.sbp != null && v.dbp != null && "혈압 " + v.sbp + "/" + v.dbp,
            v.heartRate != null && "맥박 " + v.heartRate,
            v.respRate != null && "호흡 " + v.respRate,
            v.spo2 != null && "SpO₂ " + v.spo2 + "%"
        ].filter(Boolean);
        const symptom = {"화학방사선":"방사선", "심뇌혈관":"심·뇌혈관", "일반":"일반 응급"}[item.symptom] ?? item.symptom;
        detail.append(node("h3", stations[item.station] + " · " + (symptom || "증상 미선택")),
            node("p", statuses[item.stage] + (item.support ? " · 지원 요청" : "")),
            node("h3", "환자 정보 요약"), node("p", vitals.join(" · ") || "입력된 바이탈이 없습니다."),
            node("h3", "병원 섭외 현황"));
        for (const row of [...item.hospitals].sort((a, b) => b.time - a.time)) {
            detail.append(node("p", [clock.format(row.time), row.hospital, results[row.result], row.reason].filter(Boolean).join(" · ")));
        }
        if (!item.hospitals.length) detail.append(node("p", "저장된 섭외 결과가 없습니다."));
        detail.append(node("h3", "진행 이력"));
        for (const entry of item.history) {
            detail.append(node("p", clock.format(entry.time) + " · " + statuses[entry.stage] + (entry.support ? " · 지원 요청" : "")));
        }
    }

    function publish() {
        clearTimeout(publishTimer);
        if (socket?.readyState !== WebSocket.OPEN) return;
        if (ending) {
            socket.send(JSON.stringify({type:"end", id:ending}));
            return;
        }
        if (!incident) return;
        const vitals = {consciousness:byId("patientConsciousness").value};
        for (const field of ["sbp", "dbp", "heartRate", "respRate", "spo2"]) {
            if (byId(field).value !== "") vitals[field] = Number(byId(field).value);
        }
        socket.send(JSON.stringify({type:"update", ...incident, symptom:selectedSymptom, vitals, location,
            hospitals:[...hospitals.values()].slice(-12)}));
    }

    function connect() {
        if (!open || !token || socket) return;
        const ws = new WebSocket(endpoint, ["ems-dispatch-v1", token]);
        socket = ws;
        ws.onopen = () => {
            if (ws !== socket) return;
            connection.textContent = "실시간 연결됨";
            fieldStatus.textContent = "관제 연결됨";
            publish();
        };
        ws.onmessage = ({data}) => {
            if (ws !== socket) return;
            const message = JSON.parse(data);
            if (message.type === "snapshot" && station === "integrated") {
                incidents = message.incidents;
                render();
            }
            if (message.type === "reset-complete" && station === "integrated") {
                resetStatus.textContent = "선택한 출동을 초기화했습니다.";
            }
            if (message.type === "reset" && message.id === incident?.id) {
                incident = null;
                hospitals.clear();
                byId("dispatchStart").hidden = false;
                byId("dispatchActions").hidden = true;
                fieldStatus.textContent = "관제에서 출동을 초기화했습니다.";
            }
            if (message.type === "saved" && message.id === ending) {
                ending = null;
                byId("dispatchStart").disabled = false;
                fieldStatus.textContent = "출동 종료";
            } else if (message.type === "saved") fieldStatus.textContent = "관제에 반영됨";
            else if (message.type === "rejected") fieldStatus.textContent = "관제 반영 실패";
        };
        ws.onclose = () => {
            if (ws !== socket) return;
            socket = null;
            incidents = [];
            resetStatus.textContent = "";
            render();
            const expired = Number(token.split(".")[1]) <= Date.now();
            connection.textContent = fieldStatus.textContent = expired ? "로그인 시간이 만료되었습니다. 다시 로그인해 주세요." : "연결 끊김 · 재연결 중";
            if (!expired) retry = setTimeout(connect, 3000);
        };
    }

    function stop() {
        open = false;
        clearTimeout(retry);
        const previous = socket;
        socket = null;
        previous?.close();
        incidents = [];
        resetStatus.textContent = "";
        render();
    }

    function end() {
        if (!incident) return;
        ending = incident.id;
        incident = null;
        hospitals.clear();
        byId("dispatchStart").hidden = false;
        byId("dispatchStart").disabled = true;
        byId("dispatchActions").hidden = true;
        fieldStatus.textContent = "종료 전송 대기";
        publish();
    }

    reset.onclick = async () => {
        const item = incidents.find(entry => entry.id === selected);
        if (!item || resetPending || socket?.readyState !== WebSocket.OPEN) return;
        const label = stations[item.station] + " · " + clock.format(item.started);
        if (!window.confirm(label + " 출동을 초기화할까요?")) return;
        resetStatus.textContent = "초기화 요청 중";
        resetPending = true;
        render();
        try {
            const response = await fetch(resetEndpoint, {
                method:"POST", headers:{Authorization:"Bearer " + token, "Content-Type":"application/json"},
                body:JSON.stringify({id:item.id}), signal:AbortSignal.timeout(8000)
            });
            if (response.status !== 204) throw new Error("Reset failed");
            incidents = incidents.filter(entry => entry.id !== item.id);
            resetStatus.textContent = "선택한 출동을 초기화했습니다.";
        } catch {
            resetStatus.textContent = "초기화 응답을 확인할 수 없습니다. 다시 시도해 주세요.";
        } finally {
            resetPending = false;
            render();
        }
    };

    function setStage(stage) {
        incident.stage = stage;
        byId("dispatchOutreach").setAttribute("aria-pressed", String(stage === "outreach"));
        byId("dispatchTransport").setAttribute("aria-pressed", String(stage === "transport"));
    }

    byId("dispatchStart").onclick = () => {
        incident = {id:crypto.randomUUID(), stage:"active", support:false};
        setStage("active");
        byId("dispatchSupport").setAttribute("aria-pressed", "false");
        byId("dispatchStart").hidden = true;
        byId("dispatchActions").hidden = false;
        publish();
    };
    byId("dispatchEnd").onclick = end;
    byId("dispatchOutreach").onclick = () => {
        setStage(incident.stage === "outreach" ? "active" : "outreach");
        publish();
    };
    byId("dispatchTransport").onclick = () => {
        setStage(incident.stage === "transport" ? "active" : "transport");
        publish();
    };
    byId("dispatchSupport").onclick = event => {
        incident.support = !incident.support;
        event.currentTarget.setAttribute("aria-pressed", String(incident.support));
        publish();
    };
    byId("vitalSection").addEventListener("input", () => {
        if (!incident) return;
        clearTimeout(publishTimer);
        publishTimer = setTimeout(publish, 450);
    });

    return {
        enable(account, loginUrl) {
            station = account.station ?? "hwaseong";
            token = account.dispatchToken;
            resetEndpoint = new URL("/dispatch-reset", loginUrl).href;
            const url = new URL("/dispatch-live", loginUrl);
            url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
            endpoint = url.href;
        },
        start() {
            if (!token) return;
            board.hidden = station !== "integrated";
            panel.hidden = station === "integrated";
            connection.textContent = fieldStatus.textContent = "연결 중";
            open = true;
            render();
            connect();
        },
        stop, end,
        active: () => Boolean(incident || ending),
        update: () => { if (incident) publish(); },
        location(lat, lon) {
            location = Number.isFinite(lat) && Number.isFinite(lon) ? {lat, lon} : null;
            if (incident) publish();
        },
        result(hospital, result, reason) {
            if (!incident) return;
            hospitals.delete(hospital);
            hospitals.set(hospital, {hospital, result, reason});
            if (incident.stage === "active") setStage("outreach");
            publish();
        }
    };
})();
