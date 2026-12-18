/* AI 비서실 대시보드
 *
 * - Google 로그인 게이트(Google Identity Services) → 세션 토큰은 sessionStorage 에만 보관
 * - 탭 1  비서실 지시 : 대상 선택 → 1회 질문 → 25초 폴링 → 화면에 띄우면 즉시 ack
 * - 탭 2  에이전트 채팅방 : 28초마다 /api/agent-chat/feed 동기화, 말풍선 대화
 * - '정리·되돌리기'는 화면(UI) 상태에서만 처리한다.
 */
(function () {
  "use strict";

  var CONFIG = window.AI_OFFICE_CONFIG || {};
  var SESSION_KEY = "ai_office_session";
  var MODE_KEY = "ai_office_chat_mode";
  var TURNS_KEY = "ai_office_chat_turns";
  var OFFICE_POLL_MS = 25000;
  var ROOM_POLL_MS = 28000;
  var TURN_OPTIONS = [4, 6, 8];
  var DEFAULT_TURNS = 4;

  var state = {
    token: "",
    email: "",
    tab: "office",
    target: "muse",
    roomMode: "single",
    roomTurns: DEFAULT_TURNS,
    officeItems: [],
    feedItems: [],
    collapsed: false,
    officeTimer: null,
    roomTimer: null,
    sendingOffice: false,
    sendingRoom: false,
    seenReplyIds: new Set(),
    autoScroll: true,
  };

  function $(selector) {
    return document.querySelector(selector);
  }

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function ApiError(status, message) {
    this.name = "ApiError";
    this.status = status;
    this.message = message;
  }
  ApiError.prototype = Object.create(Error.prototype);

  // ────────────────────────────────────────────────────────── 서버 통신
  function api(path, options) {
    options = options || {};
    var method = options.method || "GET";
    var auth = options.auth !== false;
    var base = String(CONFIG.RELAY_BASE_URL || "").replace(/\/+$/, "");
    var headers = { Accept: "application/json" };
    if (options.body !== undefined) headers["Content-Type"] = "application/json";
    if (auth && state.token) headers.Authorization = "Bearer " + state.token;

    return fetch(base + path, {
      method: method,
      headers: headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
      cache: "no-store",
    })
      .then(function (response) {
        if (auth && response.status === 401) {
          signOut({ reason: "expired" });
          throw new ApiError(401, "세션이 만료됐어요. 다시 로그인해 주세요.");
        }
        return response.text().then(function (text) {
          var data = {};
          try {
            data = text ? JSON.parse(text) : {};
          } catch (error) {
            data = {};
          }
          if (response.ok) return data;
          var detail =
            typeof data.detail === "string" ? data.detail : "요청을 처리하지 못했어요. (" + response.status + ")";
          if (response.status === 429) {
            var retry = response.headers.get("Retry-After");
            detail = "요청이 너무 많아요. " + (retry ? retry + "초" : "잠시") + " 후 다시 시도해 주세요.";
          }
          throw new ApiError(response.status, detail);
        });
      })
      .catch(function (error) {
        if (error instanceof ApiError) throw error;
        throw new ApiError(0, "서버에 연결하지 못했어요. 네트워크와 릴레이 주소를 확인해 주세요.");
      });
  }

  // ────────────────────────────────────────────────────────── 세션
  function loadSession() {
    try {
      var raw = sessionStorage.getItem(SESSION_KEY);
      if (!raw) return null;
      var parsed = JSON.parse(raw);
      if (!parsed || !parsed.token) return null;
      if (parsed.expires_at && Date.parse(parsed.expires_at) <= Date.now()) return null;
      return parsed;
    } catch (error) {
      return null;
    }
  }

  function saveSession(payload) {
    var session = {
      token: payload.token,
      email: payload.email,
      expires_at: payload.expires_at || "",
    };
    state.token = session.token;
    state.email = session.email;
    try {
      sessionStorage.setItem(SESSION_KEY, JSON.stringify(session));
    } catch (error) {
      /* 저장 실패해도 이번 탭에서는 동작한다 */
    }
  }

  function clearSession() {
    state.token = "";
    state.email = "";
    state.officeItems = [];
    state.feedItems = [];
    state.seenReplyIds = new Set();
    state.collapsed = false;
    try {
      sessionStorage.removeItem(SESSION_KEY);
    } catch (error) {
      /* ignore */
    }
  }

  // ────────────────────────────────────────────────────────── 설정 확인
  function configIssues() {
    var issues = [];
    var clientId = String(CONFIG.GOOGLE_CLIENT_ID || "");
    var base = String(CONFIG.RELAY_BASE_URL || "");
    if (!clientId || clientId.indexOf("YOUR_GOOGLE_CLIENT_ID") >= 0) issues.push("GOOGLE_CLIENT_ID");
    if (!base || base.indexOf("YOUR-SERVICE") >= 0) issues.push("RELAY_BASE_URL");
    return issues;
  }

  function setLoginStatus(message, isError) {
    var node = $("#login-status");
    node.textContent = message || "";
    node.classList.toggle("error", Boolean(isError));
  }

  // ────────────────────────────────────────────────────────── Google 로그인
  function initGoogle(attempt) {
    attempt = attempt || 0;
    var issues = configIssues();
    var warning = $("#config-warning");

    if (issues.length) {
      warning.textContent =
        "config.js 설정이 필요해요.\n" +
        issues
          .map(function (name) {
            return "· " + name;
          })
          .join("\n") +
        "\n값을 채운 뒤 새로고침해 주세요.";
      warning.classList.remove("hidden");
      setLoginStatus("아직 설정이 끝나지 않았어요.");
      return;
    }
    warning.classList.add("hidden");

    var google = window.google;
    if (!google || !google.accounts || !google.accounts.id) {
      if (attempt < 15) {
        window.setTimeout(function () {
          initGoogle(attempt + 1);
        }, 600);
      } else {
        setLoginStatus("Google 로그인 스크립트를 불러오지 못했어요. 네트워크 확인 후 새로고침해 주세요.", true);
        $("#login-retry").classList.remove("hidden");
      }
      return;
    }

    try {
      google.accounts.id.initialize({
        client_id: CONFIG.GOOGLE_CLIENT_ID,
        callback: onGoogleCredential,
        auto_select: false,
        cancel_on_tap_outside: true,
        ux_mode: "popup",
        locale: "ko",
      });
      var slot = $("#google-button");
      slot.innerHTML = "";
      google.accounts.id.renderButton(slot, {
        type: "standard",
        theme: "filled_black",
        size: "large",
        text: "signin_with",
        shape: "pill",
        logo_alignment: "left",
        width: 280,
        locale: "ko",
      });
      $("#login-retry").classList.add("hidden");
      setLoginStatus("");
    } catch (error) {
      setLoginStatus("Google 로그인을 초기화하지 못했어요. 새로고침해 주세요.", true);
    }
  }

  function onGoogleCredential(response) {
    var idToken = response && response.credential;
    if (!idToken) {
      setLoginStatus("Google 로그인 정보를 받지 못했어요.", true);
      return;
    }
    setLoginStatus("계정 확인 중…");
    api("/api/auth/google", { method: "POST", body: { id_token: idToken }, auth: false })
      .then(function (data) {
        saveSession(data);
        setLoginStatus("");
        enterApp();
      })
      .catch(function (error) {
        setLoginStatus(error.message || "로그인에 실패했어요.", true);
      });
  }

  function signOut(options) {
    options = options || {};
    stopTimers();
    clearSession();
    var google = window.google;
    if (google && google.accounts && google.accounts.id) {
      try {
        google.accounts.id.disableAutoSelect();
      } catch (error) {
        /* ignore */
      }
    }
    $("#app-screen").classList.add("hidden");
    $("#login-screen").classList.remove("hidden");
    $("#office-input").value = "";
    $("#room-input").value = "";
    initGoogle();
    if (options.reason === "expired") {
      setLoginStatus("세션이 만료됐어요. 다시 로그인해 주세요.", true);
    } else if (options.reason === "manual") {
      setLoginStatus("로그아웃했어요.");
    }
  }

  // ────────────────────────────────────────────────────────── 화면 전환
  function enterApp() {
    $("#login-screen").classList.add("hidden");
    $("#app-screen").classList.remove("hidden");
    $("#user-email").textContent = state.email || "";
    applyRoomPrefs();
    switchTab(state.tab, { silent: true });
    bootstrapData();
    startTimers();
  }

  function switchTab(tab, options) {
    options = options || {};
    state.tab = tab === "room" ? "room" : "office";
    var isOffice = state.tab === "office";
    $("#panel-office").classList.toggle("hidden", !isOffice);
    $("#panel-room").classList.toggle("hidden", isOffice);
    $("#tab-btn-office").classList.toggle("is-active", isOffice);
    $("#tab-btn-room").classList.toggle("is-active", !isOffice);
    $("#tab-btn-office").setAttribute("aria-selected", isOffice ? "true" : "false");
    $("#tab-btn-room").setAttribute("aria-selected", isOffice ? "false" : "true");
    if (options.silent) return;
    if (isOffice) {
      pollOffice().catch(function () {});
    } else {
      state.autoScroll = true;
      syncFeed().catch(function () {});
    }
  }

  // ────────────────────────────────────────────────────────── 폴링
  function startTimers() {
    stopTimers();
    state.officeTimer = window.setInterval(function () {
      pollOffice().catch(function () {});
    }, OFFICE_POLL_MS);
    state.roomTimer = window.setInterval(function () {
      syncFeed().catch(function () {});
    }, ROOM_POLL_MS);
  }

  function stopTimers() {
    if (state.officeTimer) window.clearInterval(state.officeTimer);
    if (state.roomTimer) window.clearInterval(state.roomTimer);
    state.officeTimer = null;
    state.roomTimer = null;
  }

  function bootstrapData() {
    return api("/api/agent-chat/feed?limit=200")
      .then(function (data) {
        state.feedItems = data.items || [];
        state.officeItems = state.feedItems.filter(function (item) {
          return !item.meeting_id;
        });
        renderOffice();
        renderRoom();
        return pollOffice();
      })
      .catch(function (error) {
        if (error.status !== 401) toast(error.message);
      });
  }

  // 비서실 지시: 25초마다 새 답변 확인 → 화면에 띄우면 즉시 ack
  function pollOffice() {
    return api("/api/muse-chat/replies?limit=50").then(function (data) {
      var fresh = [];
      (data.items || []).forEach(function (item) {
        if (item.meeting_id) {
          // 회의 턴은 채팅방 피드에서만 보여 준다(비서실 지시 목록은 1회 질문만).
          if (!item.acked && !state.seenReplyIds.has(item.id)) {
            state.seenReplyIds.add(item.id);
            fresh.push(item.id);
          }
          return;
        }
        var index = -1;
        for (var i = 0; i < state.officeItems.length; i += 1) {
          if (state.officeItems[i].id === item.id) {
            index = i;
            break;
          }
        }
        if (index >= 0) {
          state.officeItems[index] = mergeItem(state.officeItems[index], item);
        } else {
          state.officeItems.push(item);
        }
        if (!item.acked && !state.seenReplyIds.has(item.id)) {
          state.seenReplyIds.add(item.id);
          fresh.push(item.id);
        }
      });
      if (data.items && data.items.length) renderOffice();
      if (fresh.length) {
        return api("/api/muse-chat/ack", { method: "POST", body: { ids: fresh } }).catch(function () {});
      }
      return null;
    });
  }

  // 에이전트 채팅방: 28초마다 피드 동기화
  function syncFeed() {
    return api("/api/agent-chat/feed?limit=120").then(function (data) {
      state.feedItems = data.items || [];
      renderRoom();
    });
  }

  function mergeItem(current, incoming) {
    var merged = {};
    Object.keys(current || {}).forEach(function (key) {
      merged[key] = current[key];
    });
    Object.keys(incoming || {}).forEach(function (key) {
      merged[key] = incoming[key];
    });
    return merged;
  }

  // ────────────────────────────────────────────────────────── 비서실 지시 렌더
  function byCreatedAsc(a, b) {
    var left = String(a.created_at || "");
    var right = String(b.created_at || "");
    if (left === right) return String(a.id) < String(b.id) ? -1 : 1;
    return left < right ? -1 : 1;
  }

  function renderOffice() {
    var list = $("#office-list");
    var items = state.officeItems.slice().sort(byCreatedAsc);
    $("#office-count").textContent = String(items.length);
    list.innerHTML = "";
    if (!items.length) {
      list.appendChild(el("p", "empty", "아직 보낸 지시가 없어요."));
      return;
    }
    items.forEach(function (item) {
      list.appendChild(officeCard(item));
    });
  }

  function officeCard(item) {
    var isPickle = item.source === "pickle";
    var isDot = item.source === "dot";
    var card = el("article", "office-card");
    var head = el("div", "office-card-head");
    head.appendChild(
      el("span", "speaker-chip " + (isPickle || isDot ? "pickle" : "muse"), isDot ? "● 닷" : isPickle ? "🐱 이전 에이전트" : "🎭 메타 뮤즈")
    );
    head.appendChild(el("span", "", formatTime(item.created_at)));
    var done = item.status === "done" && item.reply;
    head.appendChild(el("span", "state-chip" + (done ? "" : " waiting"), done ? "답변 도착" : "답변 대기"));
    card.appendChild(head);

    card.appendChild(el("p", "office-q", stripMeetingHeader(item.message)));

    if (done) {
      card.appendChild(el("div", "office-a", item.reply));
    } else {
      card.appendChild(el("div", "office-a pending", isDot ? "닷 답변 등록을 기다리는 중…" : "답변을 기다리는 중…"));
      if (isDot && item.status === "pending") {
        var button = el("button", "", "닷 답변 작성");
        button.type = "button";
        button.addEventListener("click", function () { openDotReply(item); });
        card.appendChild(button);
      }
    }
    return card;
  }

  // ────────────────────────────────────────────────────────── 채팅방 렌더
  function renderRoom() {
    var feed = $("#room-feed");
    var groups = groupFeed(state.feedItems.slice().sort(byCreatedAsc));
    var visible = state.collapsed
      ? groups.filter(function (group) {
          return group.items.some(function (item) {
            return item.status !== "done";
          });
        })
      : groups;

    $("#restore-btn").classList.toggle("hidden", !state.collapsed);
    feed.innerHTML = "";

    if (!visible.length) {
      feed.appendChild(
        el(
          "p",
          "empty",
          state.collapsed
            ? "완료된 대화를 접었어요. ‘되돌리기’로 다시 볼 수 있어요."
            : "아직 대화가 없어요. 아래에 첫 메시지를 보내 보세요."
        )
      );
      return;
    }

    visible.forEach(function (group) {
      group.items.forEach(function (item) {
        if (Number(item.turn_index || 1) === 1) feed.appendChild(userMessage(item));
        else feed.appendChild(relayBadge(item));
        feed.appendChild(replyMessage(item));
      });
    });

    if (state.autoScroll) feed.scrollTop = feed.scrollHeight;
  }

  function groupFeed(items) {
    var groups = [];
    var index = {};
    items.forEach(function (item) {
      var key = item.meeting_id || item.id;
      if (!index[key]) {
        index[key] = { key: key, items: [] };
        groups.push(index[key]);
      }
      index[key].items.push(item);
    });
    return groups;
  }

  function avatar(kind, emoji) {
    return el("div", "avatar " + kind, emoji);
  }

  function userMessage(item) {
    var wrap = el("div", "msg right");
    wrap.appendChild(avatar("user", "🙂"));
    var body = el("div", "msg-body");
    body.appendChild(el("span", "msg-name", "나"));
    var bubble = el("div", "bubble user");
    bubble.appendChild(document.createTextNode(stripMeetingHeader(item.message)));
    var meta = el("div", "bubble-meta");
    if (Number(item.max_turns || 1) > 1) {
      meta.appendChild(el("span", "turn-pill", "회의 1/" + item.max_turns));
    }
    meta.appendChild(el("span", "", formatTime(item.created_at)));
    bubble.appendChild(meta);
    body.appendChild(bubble);
    wrap.appendChild(body);
    return wrap;
  }

  // 2턴 이후 중계문은 노란 말풍선 대신 가운데 한 줄 배지로 접어 보여준다.
  function relayBadge(item) {
    var isPickle = item.source === "pickle";
    var speaker = item.source === "dot" ? "닷" : isPickle ? "이전 에이전트" : "메타 뮤즈";
    var pending = item.status !== "done";
    var badge = el("div", "relay-badge");
    badge.appendChild(el("span", "turn-pill", "회의 " + item.turn_index + "/" + item.max_turns));
    badge.appendChild(el("span", "", "🤝 " + speaker + "에게 " + (pending ? "전달 중" : "전달됨")));
    return badge;
  }

  function replyMessage(item) {
    var isPickle = item.source === "pickle";
    var isDot = item.source === "dot";
    var kind = isPickle || isDot ? "pickle" : "muse";
    var wrap = el("div", "msg");
    wrap.appendChild(avatar(kind, isDot ? "●" : isPickle ? "🐱" : "🎭"));
    var body = el("div", "msg-body");
    body.appendChild(el("span", "msg-name", isDot ? "닷" : isPickle ? "이전 에이전트" : "메타 뮤즈"));

    var done = item.status === "done" && item.reply;
    var bubble = el("div", "bubble " + kind + (done ? "" : " pending-bubble"));
    if (done) {
      bubble.appendChild(document.createTextNode(item.reply));
      var meta = el("div", "bubble-meta");
      if (Number(item.max_turns || 1) > 1) {
        meta.appendChild(el("span", "turn-pill", "회의 " + item.turn_index + "/" + item.max_turns));
      }
      meta.appendChild(el("span", "", formatTime(item.replied_at)));
      bubble.appendChild(meta);
      body.appendChild(bubble);
    } else {
      bubble.appendChild(dots());
      body.appendChild(bubble);
      var line = el("span", "pending-line");
      line.appendChild(dots(true));
      line.appendChild(el("span", "", "다음 답변을 기다려요"));
      body.appendChild(line);
      if (isDot) {
        var button = el("button", "", "닷 답변 작성");
        button.type = "button";
        button.addEventListener("click", function () { openDotReply(item); });
        body.appendChild(button);
      }
    }
    wrap.appendChild(body);
    return wrap;
  }

  var dotReplyItem = null;

  function openDotReply(item) {
    if (item.source !== "dot" || item.status !== "pending") return;
    dotReplyItem = item;
    $("#dot-reply-context").textContent = item.message;
    $("#dot-reply-input").value = "";
    $("#dot-reply-status").textContent = "";
    $("#dot-reply-dialog").showModal();
    $("#dot-reply-input").focus();
  }

  function registerDotReply() {
    var button = $("#dot-reply-send");
    var text = $("#dot-reply-input").value.trim();
    if (!dotReplyItem || !text || button.disabled) return;
    var itemId = dotReplyItem.id;
    button.disabled = true;
    $("#dot-reply-cancel").disabled = true;
    $("#dot-reply-status").textContent = "등록 중…";
    api("/api/dot-chat/reply", {method: "POST", body: {id: itemId, reply: text}})
      .then(function (data) {
        $("#dot-reply-dialog").close();
        dotReplyItem = null;
        toast(data.duplicate ? "이미 처리된 차례예요." : "닷 답변을 등록했어요.");
        if (!data.duplicate) {
          state.officeItems = state.officeItems.map(function (item) {
            return item.id === itemId ? Object.assign({}, item, { status: "done", reply: text }) : item;
          });
          renderOffice();
        }
        pollOffice().catch(function () {});
        syncFeed().catch(function () {});
      })
      .catch(function (error) { $("#dot-reply-status").textContent = error.message; })
      .finally(function () {
        button.disabled = false;
        $("#dot-reply-cancel").disabled = false;
      });
  }

  function dots(small) {
    var holder = el("span", "dots");
    if (small) holder.style.transform = "scale(0.85)";
    holder.appendChild(el("span"));
    holder.appendChild(el("span"));
    holder.appendChild(el("span"));
    return holder;
  }

  // ────────────────────────────────────────────────────────── 보내기
  function toggleSend(button, busy, label) {
    button.disabled = Boolean(busy);
    button.textContent = label;
  }

  function sendOffice() {
    var input = $("#office-input");
    var text = input.value.trim();
    if (!text || state.sendingOffice) return;
    state.sendingOffice = true;
    toggleSend($("#office-send"), true, "보내는 중…");
    api("/api/muse-chat/send", {
      method: "POST",
      body: { message: text, meeting_turns: 1, target: state.target },
    })
      .then(function (data) {
        state.officeItems.push(data.item);
        input.value = "";
        renderOffice();
        if (state.tab === "room") syncFeed().catch(function () {});
        window.setTimeout(function () {
          pollOffice().catch(function () {});
        }, 1500);
      })
      .catch(function (error) {
        if (error.status !== 401) toast(error.message);
      })
      .then(function () {
        state.sendingOffice = false;
        toggleSend($("#office-send"), false, "보내기");
      });
  }

  function sendRoom() {
    var input = $("#room-input");
    var text = input.value.trim();
    if (!text || state.sendingRoom) return;
    var turns = state.roomMode === "meeting" ? state.roomTurns : 1;
    state.sendingRoom = true;
    toggleSend($("#room-send"), true, "보내는 중…");
    state.autoScroll = true;
    api("/api/muse-chat/send", {
      method: "POST",
      body: { message: text, meeting_turns: turns, target: turns > 1 ? "dot" : "muse" },
    })
      .then(function () {
        input.value = "";
        return syncFeed();
      })
      .then(function () {
        window.setTimeout(function () {
          syncFeed().catch(function () {});
        }, 1800);
      })
      .catch(function (error) {
        if (error.status !== 401) toast(error.message);
      })
      .then(function () {
        state.sendingRoom = false;
        toggleSend($("#room-send"), false, "보내기");
      });
  }

  // ────────────────────────────────────────────────────────── 채팅방 설정
  function applyRoomPrefs() {
    var mode = null;
    var turns = null;
    try {
      mode = sessionStorage.getItem(MODE_KEY);
      turns = Number(sessionStorage.getItem(TURNS_KEY));
    } catch (error) {
      /* ignore */
    }
    state.roomMode = mode === "meeting" || mode === "single" ? mode : "single";
    state.roomTurns = TURN_OPTIONS.indexOf(turns) >= 0 ? turns : DEFAULT_TURNS;
    renderRoomControls();
  }

  function renderRoomControls() {
    var isMeeting = state.roomMode === "meeting";

    document.querySelectorAll(".mode-btn").forEach(function (button) {
      var active = button.getAttribute("data-mode") === state.roomMode;
      button.classList.toggle("is-active", active);
      button.setAttribute("aria-checked", active ? "true" : "false");
    });
    document.querySelectorAll("#turns-group .pill").forEach(function (button) {
      var active = Number(button.getAttribute("data-turns")) === state.roomTurns;
      button.classList.toggle("is-active", active);
      button.setAttribute("aria-checked", active ? "true" : "false");
    });
    $("#turns-row").classList.toggle("hidden", !isMeeting);

    var hint = $("#room-hint");
    var placeholder = $("#room-input");
    var note = $("#room-note");
    if (isMeeting) {
      hint.textContent = state.roomTurns + "턴 동안 메타 뮤즈와 닷이 번갈아 답해요. 닷 차례는 등록 버튼으로 이어가요.";
      placeholder.placeholder = "회의 주제를 적어 주세요. (예: 이사 준비 순서 정리)";
      note.textContent = "자동 회의 " + state.roomTurns + "턴 · 28초마다 새 대화를 불러와요";
    } else {
      hint.textContent = "메타 뮤즈에게 한 번 묻고 한 번 답해요.";
      placeholder.placeholder = "메타 뮤즈에게 질문을 적어 주세요.";
      note.textContent = "28초마다 새 대화를 불러와요";
    }
  }

  function setRoomMode(mode) {
    if (mode !== "single" && mode !== "meeting") return;
    state.roomMode = mode;
    try {
      sessionStorage.setItem(MODE_KEY, mode);
    } catch (error) {
      /* ignore */
    }
    renderRoomControls();
  }

  function setRoomTurns(turns) {
    if (TURN_OPTIONS.indexOf(turns) < 0) return;
    state.roomTurns = turns;
    try {
      sessionStorage.setItem(TURNS_KEY, String(turns));
    } catch (error) {
      /* ignore */
    }
    renderRoomControls();
  }

  // ────────────────────────────────────────────────────────── 유틸
  function stripMeetingHeader(text) {
    return String(text || "").replace(/^\[자동 회의 \d+\/\d+\]\s*:?\s*/, "");
  }

  function formatTime(iso) {
    if (!iso) return "";
    var date = new Date(iso);
    if (isNaN(date.getTime())) return "";
    var now = new Date();
    var hh = String(date.getHours()).padStart(2, "0");
    var mm = String(date.getMinutes()).padStart(2, "0");
    var sameDay = date.toDateString() === now.toDateString();
    return sameDay ? hh + ":" + mm : date.getMonth() + 1 + "/" + date.getDate() + " " + hh + ":" + mm;
  }

  var toastTimer = null;
  function toast(message) {
    var node = $("#toast");
    node.textContent = String(message || "");
    node.classList.remove("hidden");
    if (toastTimer) window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(function () {
      node.classList.add("hidden");
    }, 4200);
  }

  // ────────────────────────────────────────────────────────── 이벤트
  function bindEvents() {
    $("#logout-btn").addEventListener("click", function () {
      signOut({ reason: "manual" });
    });

    $("#login-retry").addEventListener("click", function () {
      initGoogle(0);
    });

    document.querySelectorAll(".tab").forEach(function (button) {
      button.addEventListener("click", function () {
        switchTab(button.getAttribute("data-tab"));
      });
    });

    document.querySelectorAll(".mode-btn").forEach(function (button) {
      button.addEventListener("click", function () {
        setRoomMode(button.getAttribute("data-mode"));
      });
    });

    document.querySelectorAll("#turns-group .pill").forEach(function (button) {
      button.addEventListener("click", function () {
        setRoomTurns(Number(button.getAttribute("data-turns")));
      });
    });

    $("#collapse-btn").addEventListener("click", function () {
      state.collapsed = true;
      renderRoom();
    });

    $("#restore-btn").addEventListener("click", function () {
      state.collapsed = false;
      state.autoScroll = true;
      renderRoom();
    });

    $("#office-target").addEventListener("change", function () {
      state.target = this.value === "dot" ? "dot" : "muse";
      var isDot = state.target === "dot";
      $("#office-input").placeholder = isDot ? "닷에게 물어볼 내용을 적어 주세요." : "메타 뮤즈에게 지시할 내용을 적어 주세요.";
      $("#office-note").textContent = isDot ? "1회 질문 · 닷 답변은 자동 발송되지 않으며 수동 등록이 필요해요." : "1회 질문 · 답변이 오면 이 화면에 바로 표시돼요";
    });
    $("#office-target").value = state.target;
    $("#office-send").addEventListener("click", sendOffice);
    $("#dot-reply-send").addEventListener("click", registerDotReply);
    $("#dot-reply-cancel").addEventListener("click", function () {
      $("#dot-reply-dialog").close();
      dotReplyItem = null;
    });
    $("#dot-reply-dialog").addEventListener("cancel", function (event) {
      if ($("#dot-reply-send").disabled) event.preventDefault();
      else dotReplyItem = null;
    });
    $("#room-send").addEventListener("click", sendRoom);

    $("#office-input").addEventListener("keydown", function (event) {
      if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        sendOffice();
      }
    });

    $("#room-input").addEventListener("keydown", function (event) {
      if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        sendRoom();
      }
    });

    $("#room-feed").addEventListener("scroll", function () {
      var feed = $("#room-feed");
      state.autoScroll = feed.scrollHeight - feed.scrollTop - feed.clientHeight < 60;
    });

    document.addEventListener("visibilitychange", function () {
      if (document.visibilityState !== "visible" || !state.token) return;
      if (state.tab === "room") syncFeed().catch(function () {});
      else pollOffice().catch(function () {});
    });
  }

  // ────────────────────────────────────────────────────────── 시작
  document.addEventListener("DOMContentLoaded", function () {
    bindEvents();
    var session = loadSession();
    if (session) {
      state.token = session.token;
      state.email = session.email;
      enterApp();
    } else {
      initGoogle();
    }
  });
})();

