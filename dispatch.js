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
    let filter = "all";
    const filters = board.querySelectorAll("[data-dispatch-filter]");
    for (const button of filters) {
        button.onclick = () => {
            filter = button.dataset.dispatchFilter;
            for (const option of filters) option.setAttribute("aria-pressed", String(option === button));
            render();
        };
    }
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

    function icon(name) {
        const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
        svg.setAttribute("viewBox", "0 0 24 24");
        svg.setAttribute("aria-hidden", "true");
        const use = document.createElementNS(svg.namespaceURI, "use");
        use.setAttribute("href", "#ems-icon-" + name);
        svg.append(use);
        return svg;
    }

    function badge(label, tone) {
        const badge = node("span", label, "dispatch-badge");
        badge.dataset.result = tone;
        return badge;
    }

    function symptomLabel(value) {
        return ({"화학방사선":"방사선", "심뇌혈관":"심·뇌혈관", "일반":"일반 응급"}[value] ?? value) || "증상 미입력";
    }

    function render() {
        incidents.sort((a, b) => Number(b.support) - Number(a.support) || b.updated - a.updated);
        const shown = filter === "all" ? incidents : incidents.filter(entry => entry.stage === filter);
        const item = shown.find(entry => entry.id === selected) ?? shown[0];
        selected = item?.id;
        reset.disabled = !selected || resetPending || socket?.readyState !== WebSocket.OPEN;
        byId("dispatchTotals").replaceChildren(...[
            ["전체 사업장", Object.keys(stations).length, "station"],
            ["진행 중 출동", incidents.length, "ambulance"],
            ["병원 섭외 중", incidents.filter(entry => entry.stage === "outreach").length, "medical"],
            ["이송 중", incidents.filter(entry => entry.stage === "transport").length, "route"],
            ["지원 요청", incidents.filter(entry => entry.support).length, "phone"]
        ].map(([label, value, iconName]) => {
            const card = node("div", "", "dispatch-tile");
            card.append(icon(iconName), node("span", label), node("strong", value), icon(iconName));
            return card;
        }));
        for (const button of filters) {
            const stage = button.dataset.dispatchFilter;
            const count = stage === "all" ? incidents.length : incidents.filter(entry => entry.stage === stage).length;
            button.textContent = (statuses[stage] ?? "전체") + " " + count;
        }
        byId("dispatchList").replaceChildren(...(shown.length ? shown.map(entry => {
            const card = selectButton(entry, "");
            const status = badge(statuses[entry.stage], entry.stage === "transport" ? "confirmed" : "");
            const location = node("span", "", "dispatch-list-location");
            location.append(icon("pin"), node("span", stations[entry.station]));
            card.append(status, node("time", clock.format(entry.started)),
                location, node("strong", symptomLabel(entry.symptom), "dispatch-list-symptom"),
                node("span", entry.support ? "지원 요청" : "", "dispatch-support-label"));
            card.dataset.stage = entry.stage;
            card.dataset.support = String(entry.support);
            return card;
        }) : [node("p", "표시할 출동이 없습니다.")]));
        const summary = Object.entries(stations).map(([key, name]) => {
            const entries = incidents.filter(entry => entry.station === key);
            const label = entries.some(entry => entry.support) ? "지원 요청" : statuses[entries[0]?.stage] ?? "공유 출동 없음";
            return {name, count:entries.length, label};
        });
        byId("dispatchStations").replaceChildren(...summary.map(({name, count}) => {
            const card = node("div", "", "dispatch-tile");
            card.append(node("strong", name), node("small", "출동 " + count + "건"));
            return card;
        }));
        byId("dispatchOperations").replaceChildren(...summary.map(({name, count, label}) => {
            const card = node("article", "", "dispatch-operation");
            card.append(node("strong", name), badge(label, {"지원 요청":"rejected", "이송 중":"confirmed", "병원 섭외 중":"pending", "현장 활동":""}[label] ?? "idle"), icon("ambulance"),
                node("small", "진행 중 출동 " + count + "건"));
            return card;
        }));

        const map = byId("dispatchMap");
        map.replaceChildren();
        const located = shown.filter(entry => entry.location);
        if (!located.length) map.append(node("p", "공유된 출동 위치가 없습니다."));
        else {
            const xs = located.map(entry => entry.location.lon);
            const ys = located.map(entry => -entry.location.lat);
            const minX = Math.min(...xs), minY = Math.min(...ys);
            const spanX = Math.max(...xs) - minX, spanY = Math.max(...ys) - minY;
            for (const [index, entry] of located.entries()) {
                const point = selectButton(entry, "");
                point.append(icon("pin"), node("span", stations[entry.station]));
                point.dataset.stage = entry.stage;
                point.style.left = (spanX ? 18 + 64 * (xs[index] - minX) / spanX : 50) + "%";
                point.style.top = (spanY ? 16 + 68 * (ys[index] - minY) / spanY : 50) + "%";
                map.append(point);
            }
        }
        const alerts = incidents.flatMap(entry => [
            ...entry.history.filter(event => event.support).slice(-1).filter(() => entry.support)
                .map(event => ({time:event.time, text:stations[entry.station], label:"지원 요청", tone:"rejected"})),
            ...entry.hospitals.filter(row => ["confirmed", "pending"].includes(row.result))
                .map(row => ({time:row.time, text:stations[entry.station] + " · " + row.hospital, label:results[row.result], tone:row.result}))
        ]).sort((a, b) => b.time - a.time).slice(0, 5);
        byId("dispatchAlerts").replaceChildren(...(alerts.length ? alerts.map(alert => {
            const row = node("p", "");
            row.append(badge(alert.label, alert.tone), node("span", alert.text), node("time", clock.format(alert.time)));
            return row;
        }) : [node("p", "표시할 알림이 없습니다.")]));
        const detail = byId("dispatchDetail");
        detail.replaceChildren();
        const title = node("div", "", "dispatch-detail-title");
        if (item) {
            title.append(node("strong", stations[item.station]), node("time", clock.format(item.started)),
                badge(statuses[item.stage], {transport:"confirmed", outreach:"pending"}[item.stage] ?? ""));
            if (item.support) title.append(badge("지원 요청", "rejected"));
        } else {
            title.append(node("strong", "선택된 출동 없음"), node("small", "출동 목록에서 확인할 건을 선택하세요."));
        }
        detail.append(title);
        const v = item?.vitals ?? {};
        const vitals = [
            ["의식", v.consciousness],
            ["혈압", v.sbp != null && v.dbp != null ? v.sbp + "/" + v.dbp : null],
            ["맥박", v.heartRate],
            ["호흡", v.respRate],
            ["SpO₂", v.spo2 != null ? v.spo2 + "%" : null]
        ];
        const vitalGrid = node("div", "", "dispatch-vitals");
        for (const [label, value] of vitals) {
            const cell = node("div", "");
            cell.append(node("span", label), node("strong", value ?? "—"));
            vitalGrid.append(cell);
        }
        const renderSection = (heading, iconName) => {
            const section = node("section", "", "dispatch-detail-section");
            const title = node("h3", "");
            title.append(icon(iconName), node("span", heading));
            const body = node("div", "", "dispatch-detail-body");
            section.append(title, body);
            detail.append(section);
            return body;
        };
        const incidentInfo = renderSection("출동 정보", "records");
        incidentInfo.append(node("p", item ? "사업장 · " + stations[item.station] : "사업장 · —"),
            node("p", "주요 증상 · " + (item ? symptomLabel(item.symptom) : "—")));
        renderSection("환자 정보 요약", "pulse").append(vitalGrid);
        const outreach = renderSection("병원 섭외 현황", "medical");
        for (const row of [...(item?.hospitals ?? [])].sort((a, b) => b.time - a.time)) {
            const result = node("p", "", "dispatch-hospital");
            const badge = node("span", results[row.result], "dispatch-badge");
            badge.dataset.result = row.result;
            result.append(node("strong", row.hospital), badge, node("small", [clock.format(row.time), row.reason].filter(Boolean).join(" · ")));
            outreach.append(result);
        }
        if (!item?.hospitals.length) outreach.append(node("p", "저장된 섭외 결과가 없습니다."));
        const history = renderSection("처리 타임라인", "route");
        if (!item?.history.length) history.append(node("p", "표시할 진행 이력이 없습니다."));
        for (const entry of item?.history ?? []) {
            const row = node("p", "", "dispatch-history");
            row.append(node("time", clock.format(entry.time)), node("span", statuses[entry.stage] + (entry.support ? " · 지원 요청" : "")));
            history.append(row);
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
