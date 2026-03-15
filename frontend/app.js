(function () {
    const promptEl = document.getElementById("prompt");
    const workDirEl = document.getElementById("working-dir");
    const multiRunEl = document.getElementById("multi-run");
    const iterCountEl = document.getElementById("iteration-count");
    const runBtn = document.getElementById("run-btn");
    const cancelBtn = document.getElementById("cancel-btn");
    const resultsEl = document.getElementById("results");
    const tabsEl = document.getElementById("tabs");

    const clis = ["claude", "codex", "gemini"];
    let currentRunId = null;
    let ws = null;
    // iteration -> { claude: "...", codex: "...", gemini: "..." }
    let outputs = {};
    // iteration -> { claude: "running", codex: "done", gemini: "" }
    let statuses = {};
    let activeTab = 1;
    let totalIterations = 1;

    // Toggle iteration count input
    multiRunEl.addEventListener("change", () => {
        iterCountEl.disabled = !multiRunEl.checked;
    });

    // Fetch models and populate dropdowns
    async function loadModels() {
        try {
            const res = await fetch("/api/models");
            if (!res.ok) throw new Error("Failed to load models");
            const data = await res.json();
            for (const cli of clis) {
                const sel = document.getElementById("model-" + cli);
                sel.innerHTML = "";
                for (const m of data[cli].models) {
                    const opt = document.createElement("option");
                    opt.value = m;
                    opt.textContent = m;
                    if (m === data[cli].default) opt.selected = true;
                    sel.appendChild(opt);
                }
            }
            // Populate effort dropdowns for CLIs that have them
            for (const cli of clis) {
                if (data[cli].efforts) {
                    const effortSel = document.getElementById(cli + "-effort");
                    if (!effortSel) continue;
                    effortSel.innerHTML = "";
                    for (const effort of data[cli].efforts) {
                        const opt = document.createElement("option");
                        opt.value = effort;
                        opt.textContent = effort;
                        if (effort === data[cli].default_effort) opt.selected = true;
                        effortSel.appendChild(opt);
                    }
                }
            }
        } catch (e) {
            console.error("Failed to load models:", e);
        }
    }

    function setRunning(active) {
        runBtn.style.display = active ? "none" : "";
        cancelBtn.style.display = active ? "" : "none";
        runBtn.disabled = active;
        promptEl.disabled = active;
    }

    function renderTabs() {
        tabsEl.innerHTML = "";
        if (totalIterations <= 1) return;
        for (let i = 1; i <= totalIterations; i++) {
            const tab = document.createElement("div");
            tab.className = "tab" + (i === activeTab ? " active" : "");
            tab.textContent = "Run " + i;
            tab.addEventListener("click", () => {
                activeTab = i;
                renderTabs();
                renderOutputs();
            });
            tabsEl.appendChild(tab);
        }
    }

    function renderOutputs() {
        const data = outputs[activeTab] || {};
        for (const cli of clis) {
            document.getElementById("output-" + cli).textContent = data[cli] || "";
        }
        renderStatuses();
    }

    function renderStatuses() {
        const s = statuses[activeTab] || {};
        for (const cli of clis) {
            const el = document.getElementById("status-" + cli);
            const status = s[cli] || "";
            el.className = "status " + status;
            if (status === "running") {
                el.innerHTML = '<span class="spinner"></span>running';
            } else {
                el.textContent = status;
            }
        }
    }

    async function startRun() {
        if (currentRunId) return;
        const prompt = promptEl.value.trim();
        if (!prompt) return;

        totalIterations = multiRunEl.checked ? parseInt(iterCountEl.value, 10) || 1 : 1;
        activeTab = 1;
        outputs = {};
        statuses = {};
        for (let i = 1; i <= totalIterations; i++) {
            outputs[i] = { claude: "", codex: "", gemini: "" };
            statuses[i] = { claude: "", codex: "", gemini: "" };
        }

        resultsEl.style.display = "";
        setRunning(true);
        renderTabs();
        renderOutputs();

        const models = {};
        for (const cli of clis) {
            models[cli] = document.getElementById("model-" + cli).value;
            // Update column headers with selected model
            document.getElementById("header-" + cli).textContent =
                cli.charAt(0).toUpperCase() + cli.slice(1) + " (" + models[cli] + ")";
        }

        const res = await fetch("/api/run", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                prompt: prompt,
                working_dir: workDirEl.value,
                models: models,
                iterations: totalIterations,
                claude_effort: document.getElementById("claude-effort").value,
                codex_effort: document.getElementById("codex-effort").value,
            }),
        });

        if (!res.ok) {
            const err = await res.json();
            alert(err.error || "Failed to start run");
            setRunning(false);
            return;
        }

        const { run_id } = await res.json();
        currentRunId = run_id;

        const proto = location.protocol === "https:" ? "wss:" : "ws:";
        ws = new WebSocket(proto + "//" + location.host + "/api/run/" + run_id + "/stream");

        ws.onmessage = (event) => {
            const msg = JSON.parse(event.data);

            if (msg.type === "output") {
                if (!outputs[msg.iteration]) outputs[msg.iteration] = { claude: "", codex: "", gemini: "" };
                outputs[msg.iteration][msg.cli] += msg.line + "\n";
                if (msg.iteration === activeTab) {
                    document.getElementById("output-" + msg.cli).textContent = outputs[activeTab][msg.cli];
                    // Auto-scroll
                    const pre = document.getElementById("output-" + msg.cli);
                    pre.scrollTop = pre.scrollHeight;
                }
            } else if (msg.type === "status") {
                if (!statuses[msg.iteration]) statuses[msg.iteration] = { claude: "", codex: "", gemini: "" };
                statuses[msg.iteration][msg.cli] = msg.status;
                if (msg.iteration === activeTab) {
                    renderStatuses();
                }
            } else if (msg.type === "error") {
                if (!statuses[msg.iteration]) statuses[msg.iteration] = { claude: "", codex: "", gemini: "" };
                statuses[msg.iteration][msg.cli] = "error";
                if (msg.iteration === activeTab) {
                    renderStatuses();
                }
                if (!outputs[msg.iteration]) outputs[msg.iteration] = { claude: "", codex: "", gemini: "" };
                outputs[msg.iteration][msg.cli] += "\n[ERROR] " + msg.error + "\n";
                if (msg.iteration === activeTab) {
                    document.getElementById("output-" + msg.cli).textContent = outputs[activeTab][msg.cli];
                }
            } else if (msg.type === "done") {
                setRunning(false);
                currentRunId = null;
            }
        };

        ws.onerror = () => {
            setRunning(false);
        };

        ws.onclose = () => {
            setRunning(false);
            currentRunId = null;
        };
    }

    async function cancelRun() {
        if (!currentRunId) return;
        await fetch("/api/run/" + currentRunId + "/cancel", { method: "POST" });
    }

    runBtn.addEventListener("click", startRun);
    cancelBtn.addEventListener("click", cancelRun);

    // Ctrl+Enter to run
    promptEl.addEventListener("keydown", (e) => {
        if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
            e.preventDefault();
            startRun();
        }
    });

    loadModels();
})();
