/**
 * Roche Plugin: Gmail 角色真实邮箱 (roche-gmail)
 * Author: 温语初
 * Version: 1.0.2
 *
 * 功能概览：
 * 1. 全原生 Gmail 风格 App 页面（收件箱 / 已发送 / 星标 / 搜索 / 按角色筛选 / 信纸详情）
 * 2. 通过 EmailJS 向你的真实邮箱投递角色来信（每人填自己的免费配置，存于 roche.storage）
 * 3. 主聊天工具 roche-gmail:send_email：角色在 Noir 聊天中可自主调用发真实邮件，并在聊天内保留 Gmail 卡片
 * 4. 发信自动读取角色人设、会话绑定用户面具、有效世界书、长期记忆与最近 50 条聊天记录
 * 5. 支持外语双语译文去重、双向回信、每日到点开屏自动来信、可选写入 Roche 主事实记忆（带确认）
 */
(function () {
  if (typeof window === "undefined" || !window.RochePlugin || typeof window.RochePlugin.register !== "function") {
    console.warn("[roche-gmail] window.RochePlugin.register 不可用");
    return;
  }

  const PLUGIN_ID = "roche-gmail";
  const APP_ID = "roche-gmail-home";
  const CARD_TYPE_ID = "gmail-card";
  const STYLE_ID = "roche-plugin-roche-gmail-style";
  const CARD_STYLE_ID = "roche-plugin-roche-gmail-card-style";
  const EMAILJS_ENDPOINT = "https://api.emailjs.com/api/v1.0/email/send";

  const STORAGE_KEYS = {
    SETTINGS: "settings",
    EMAILS: "emails",
    DAILY_LAST_DATE: "dailyLastDate",
    PENDING_OPEN_MAIL: "pendingOpenMailId"
  };

  const DEFAULT_SETTINGS = {
    toEmail: "",
    serviceId: "",
    templateId: "",
    publicKey: "",
    includeChatContext: true,
    syncCardToChat: true,
    customPrompt: "",
    dailyEnabled: false,
    dailyCharId: "",
    dailyTime: "21:00",
    dailySenderMode: "char_choice"
  };

  /* ======================== 通用工具函数 ======================== */
  function uid(prefix) {
    try {
      if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
        return (prefix || "id") + "_" + crypto.randomUUID().slice(0, 12);
      }
    } catch (_) {}
    return (prefix || "id") + "_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 7);
  }

  function escHtml(str) {
    return String(str == null ? "" : str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function pad2(n) {
    return n < 10 ? "0" + n : String(n);
  }

  function fmtDate(ms) {
    const d = new Date(ms || Date.now());
    return d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate());
  }

  function fmtClock(ms) {
    const d = new Date(ms || Date.now());
    return pad2(d.getHours()) + ":" + pad2(d.getMinutes());
  }

  function fmtMonthDay(ms) {
    const d = new Date(ms || Date.now());
    return (d.getMonth() + 1) + "月" + d.getDate() + "日";
  }

  function colorForId(id) {
    const palette = ["#1A73E8", "#EA4335", "#34A853", "#FBBC04", "#A142F4", "#24C1E0", "#E37400", "#E52592"];
    const s = String(id || "x");
    let h = 0;
    for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
    return palette[h % palette.length];
  }

  function isEmailJsConfigured(s) {
    return Boolean(s && s.toEmail && s.serviceId && s.templateId && s.publicKey);
  }

  function splitInlineTr(text) {
    const s = String(text || "");
    const m = s.match(/\n*\s*(?:【译文】|\[译文\]|中文译文[:：]?)\s*\n+([\s\S]+)$/);
    if (!m) return { body: s.trim(), tr: "" };
    return {
      body: s.slice(0, m.index).trim(),
      tr: m[1].trim()
    };
  }

  function parseAiEmailJson(rawText, fallbackName) {
    const raw = String(rawText || "").trim();
    if (!raw) return null;
    let obj = null;
    const cleaned = raw.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
    try {
      obj = JSON.parse(cleaned);
    } catch (_) {
      const m = cleaned.match(/\{[\s\S]*\}/);
      if (m) {
        try { obj = JSON.parse(m[0]); } catch (_2) {}
      }
    }
    if (obj && typeof obj === "object" && (obj.body || obj.subject)) {
      const split = splitInlineTr(obj.body || "");
      return {
        fromName: String(obj.fromName || obj.from_name || fallbackName || "").trim() || fallbackName || "角色来信",
        subject: String(obj.subject || "给你的一封信").trim(),
        subjectTr: String(obj.subjectTr || obj.subject_tr || "").trim(),
        body: split.body,
        bodyTr: String(obj.bodyTr || obj.body_tr || split.tr || "").trim()
      };
    }
    const splitRaw = splitInlineTr(raw);
    const lines = splitRaw.body.split("\n").map((l) => l.trim()).filter(Boolean);
    const firstLine = lines[0] || "给你的一封信";
    const body = lines.length > 1 ? lines.slice(1).join("\n") : splitRaw.body;
    return {
      fromName: fallbackName || "角色来信",
      subject: firstLine.replace(/^(?:主题|Subject)[:：]\s*/i, "").slice(0, 60) || "给你的一封信",
      subjectTr: "",
      body: body.trim(),
      bodyTr: splitRaw.tr
    };
  }

  function buildEmailHtml(mailObj) {
    const bodyHtml = escHtml(mailObj.body || "").replace(/\n/g, "<br>");
    const trBlock = mailObj.bodyTr
      ? '<div style="margin-top:20px;padding-top:16px;border-top:1px dashed #DADCE0;">' +
        '<div style="font-size:12px;font-weight:700;color:#1A73E8;margin-bottom:8px;">中文译文</div>' +
        (mailObj.subjectTr ? '<div style="font-size:14px;font-weight:600;color:#202124;margin-bottom:6px;">' + escHtml(mailObj.subjectTr) + "</div>" : "") +
        '<div style="font-size:14px;line-height:1.8;color:#3C4043;">' + escHtml(mailObj.bodyTr).replace(/\n/g, "<br>") + "</div>" +
        "</div>"
      : "";
    return (
      '<div style="max-width:600px;margin:0 auto;font-family:-apple-system,BlinkMacSystemFont,\'Segoe UI\',Roboto,sans-serif;background:#FFFFFF;border:1px solid #E0E3EB;border-radius:14px;overflow:hidden;">' +
      '<div style="padding:18px 22px;background:#F6F8FC;border-bottom:1px solid #E0E3EB;">' +
      '<div style="font-size:12px;color:#5F6368;margin-bottom:4px;">来自 ' + escHtml(mailObj.fromName || mailObj.charName || "") + " · " + escHtml(mailObj.dateLabel || fmtDate(mailObj.at)) + "</div>" +
      '<div style="font-size:18px;font-weight:700;color:#202124;">' + escHtml(mailObj.subject || "给你的一封信") + "</div>" +
      "</div>" +
      '<div style="padding:22px;font-size:15px;line-height:1.85;color:#202124;">' + bodyHtml + trBlock + "</div>" +
      "</div>"
    );
  }

  async function sendViaEmailJs(settings, mailObj) {
    if (!isEmailJsConfigured(settings)) {
      throw new Error("请先在右上角设置中填写完整的 EmailJS 配置");
    }
    const payload = {
      service_id: settings.serviceId.trim(),
      template_id: settings.templateId.trim(),
      user_id: settings.publicKey.trim(),
      template_params: {
        to_email: settings.toEmail.trim(),
        from_name: mailObj.fromName || mailObj.charName || "Gmail",
        subject: mailObj.subject || "给你的一封信",
        message: mailObj.body + (mailObj.bodyTr ? "\n\n【中文译文】\n" + mailObj.bodyTr : ""),
        message_html: buildEmailHtml(mailObj),
        char_name: mailObj.charName || "",
        sent_at: mailObj.dateLabel || (fmtDate(mailObj.at) + " " + fmtClock(mailObj.at))
      }
    };
    const res = await fetch(EMAILJS_ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    });
    let text = "";
    try { text = await res.text(); } catch (_) {}
    if (!res.ok) {
      throw new Error("EmailJS 发送失败 (" + res.status + ")：" + (text || "请检查 Service ID / Template ID / Public Key"));
    }
    return { ok: true, status: res.status, text: text || "OK" };
  }

  function buildCardPayload(mailObj) {
    const snippet = String(mailObj.body || "").replace(/\s+/g, " ").slice(0, 110);
    const trSnippet = mailObj.bodyTr ? String(mailObj.bodyTr).replace(/\s+/g, " ").slice(0, 90) : "";
    const modelBody = String(mailObj.body || "").replace(/\s+/g, " ").slice(0, 380);
    const modelTr = mailObj.bodyTr ? "｜译文：" + String(mailObj.bodyTr).replace(/\s+/g, " ").slice(0, 200) : "";
    const statusText = mailObj.delivered ? "已真实投递至收件箱" : "已保存至 Gmail 信箱";
    const modelText =
      "[Gmail邮件] 发件人：" + (mailObj.fromName || mailObj.charName || "未知") +
      "｜主题：《" + (mailObj.subject || "无主题") + "》｜状态：" + statusText +
      "｜正文：" + modelBody + modelTr;

    return {
      cardData: {
        mailId: mailObj.id,
        fromName: mailObj.fromName || mailObj.charName || "Gmail",
        charName: mailObj.charName || "",
        subject: mailObj.subject || "给你的一封信",
        snippet: snippet + (String(mailObj.body || "").length > 110 ? "…" : ""),
        trSnippet: trSnippet ? trSnippet + (String(mailObj.bodyTr || "").length > 90 ? "…" : "") : "",
        delivered: Boolean(mailObj.delivered),
        dateLabel: mailObj.dateLabel || fmtClock(mailObj.at)
      },
      modelText
    };
  }

  const SHARED_LS_PREFIX = "roche_plugin_roche_gmail_shared_v1_";
  const sharedMemCache = {};

  function readSharedMirror(key) {
    try {
      if (typeof localStorage !== "undefined") {
        const raw = localStorage.getItem(SHARED_LS_PREFIX + key);
        if (raw) return JSON.parse(raw);
      }
    } catch (_) {}
    return sharedMemCache[key] !== undefined ? sharedMemCache[key] : null;
  }

  function writeSharedMirror(key, value) {
    sharedMemCache[key] = value;
    try {
      if (typeof localStorage !== "undefined") {
        if (value == null) localStorage.removeItem(SHARED_LS_PREFIX + key);
        else localStorage.setItem(SHARED_LS_PREFIX + key, JSON.stringify(value));
      }
    } catch (_) {}
  }

  function mergeEmailLists(a, b) {
    const map = new Map();
    [...(Array.isArray(a) ? a : []), ...(Array.isArray(b) ? b : [])].forEach((item) => {
      if (!item || !item.id) return;
      const prev = map.get(item.id);
      if (!prev || (item.at || 0) >= (prev.at || 0)) {
        map.set(item.id, item);
      }
    });
    return Array.from(map.values())
      .sort((x, y) => (y.at || 0) - (x.at || 0))
      .slice(0, 200);
  }

  async function loadSettings(roche) {
    let fromStorage = null;
    try {
      fromStorage = roche && roche.storage ? await roche.storage.get(STORAGE_KEYS.SETTINGS) : null;
    } catch (_) {}
    const fromMirror = readSharedMirror(STORAGE_KEYS.SETTINGS);
    const merged = Object.assign(
      {},
      DEFAULT_SETTINGS,
      fromMirror && typeof fromMirror === "object" ? fromMirror : {},
      fromStorage && typeof fromStorage === "object" ? fromStorage : {}
    );
    // If scoped roche.storage lacked EmailJS fields (e.g. chat.tools scope vs app scope), fall back to mirror fields
    if (!isEmailJsConfigured(merged) && fromMirror && isEmailJsConfigured(fromMirror)) {
      merged.toEmail = merged.toEmail || fromMirror.toEmail || "";
      merged.serviceId = merged.serviceId || fromMirror.serviceId || "";
      merged.templateId = merged.templateId || fromMirror.templateId || "";
      merged.publicKey = merged.publicKey || fromMirror.publicKey || "";
    }
    return merged;
  }

  async function saveSettings(roche, settings) {
    writeSharedMirror(STORAGE_KEYS.SETTINGS, settings);
    try {
      if (roche && roche.storage && typeof roche.storage.set === "function") {
        await roche.storage.set(STORAGE_KEYS.SETTINGS, settings);
      }
    } catch (_) {}
  }

  async function loadEmails(roche) {
    let fromStorage = [];
    try {
      const list = roche && roche.storage ? await roche.storage.get(STORAGE_KEYS.EMAILS) : null;
      if (Array.isArray(list)) fromStorage = list;
    } catch (_) {}
    const fromMirror = readSharedMirror(STORAGE_KEYS.EMAILS);
    return mergeEmailLists(fromStorage, fromMirror);
  }

  async function saveEmails(roche, emails) {
    const trimmed = (emails || []).slice(0, 200);
    writeSharedMirror(STORAGE_KEYS.EMAILS, trimmed);
    try {
      if (roche && roche.storage) {
        await roche.storage.set(STORAGE_KEYS.EMAILS, trimmed);
      }
    } catch (_) {}
  }

  async function copyToClipboard(text) {
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch (_) {}
    try {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand("copy");
      document.body.removeChild(ta);
      return Boolean(ok);
    } catch (_) {
      return false;
    }
  }

  /* ======================== 收集 Roche 上下文 ======================== */
  async function gatherCharacterContext(roche, charObj, includeChatContext) {
    const conversationId = charObj.conversationId || "";
    let userPersona = null;
    try {
      if (conversationId && typeof roche.persona.getUserPersonaForConversation === "function") {
        userPersona = await roche.persona.getUserPersonaForConversation(conversationId);
      }
      if (!userPersona) {
        userPersona = await roche.persona.getActiveUserPersona();
      }
    } catch (_) {}

    let shortTermText = "";
    let longTermText = "";
    let worldbookText = "";

    if (conversationId) {
      if (includeChatContext !== false) {
        try {
          const msgs = await roche.memory.getShortTerm({ conversationId, limit: 50 });
          if (Array.isArray(msgs) && msgs.length) {
            shortTermText = msgs
              .filter((m) => m && m.text)
              .map((m) => (m.senderHandle || m.senderName || "成员") + "：" + String(m.text).slice(0, 180))
              .join("\n");
          }
        } catch (_) {}
      }

      try {
        const lt = await roche.memory.getLongTerm({ conversationId, limit: 60 });
        if (lt) {
          const parts = [];
          if (lt.core && lt.core.summary) parts.push("【核心记忆】" + lt.core.summary);
          const facts = (lt.facts || [])
            .slice(-25)
            .map((f) => f.summaryText || f.action || f.text || "")
            .filter(Boolean);
          if (facts.length) parts.push("【重要事实】\n" + facts.join("\n"));
          longTermText = parts.join("\n");
        }
      } catch (_) {}

      try {
        if (typeof roche.worldbook.getEffectiveEntries === "function") {
          const wb = await roche.worldbook.getEffectiveEntries({
            conversationId,
            includeGlobal: true,
            includeMounted: true
          });
          const entries = (wb && wb.entries) || [];
          if (entries.length) {
            worldbookText = entries
              .slice(0, 15)
              .map((e) => "《" + (e.title || "设定") + "》：" + String(e.content || "").slice(0, 260))
              .join("\n");
          }
        }
      } catch (_) {}
    }

    return {
      userPersona,
      shortTermText,
      longTermText,
      worldbookText
    };
  }

  function buildEmailMessages(params) {
    const { charObj, ctxData, senderNameMode, topic, replyToEmail, isDaily, customPrompt } = params;
    const charFormal = charObj.name || charObj.handle || "角色";
    const charPersona = charObj.persona || charObj.bio || "";
    const userObj = ctxData.userPersona || {};
    const userName = userObj.name || userObj.handle || "你";
    const userPersona = userObj.persona || userObj.bio || "";

    const sysParts = [
      "你现在完全扮演角色「" + charFormal + "」（昵称：" + (charObj.handle || charFormal) + "），给「" + userName + "」写一封真实感十足的电子邮件。",
      charPersona ? "【你的人设】\n" + charPersona : "",
      userPersona ? "【收件人设定】\n" + userPersona : "",
      ctxData.worldbookText ? "【世界书设定】\n" + ctxData.worldbookText : "",
      ctxData.longTermText ? "【你们的记忆】\n" + ctxData.longTermText : "",
      ctxData.shortTermText ? "【最近 50 条私聊记录（可自然衔接刚聊过的话题）】\n" + ctxData.shortTermText : "",
      "【发信要求】",
      senderNameMode === "fixed"
        ? "1. 发件人署名（fromName）固定填「" + charFormal + "」。"
        : "1. 发件人署名（fromName）由你按角色性格与和对方的亲密程度自由拟定（可以是名字、昵称、小名或有梗的署名）。",
      "2. 严格贴合人设语气，不要写 AI 模板腔、不要过度煽情套话；如果你的人设平时使用外语，请用该外语撰写 subject 和 body，同时在 subjectTr 和 bodyTr 中提供自然流畅的中文译文；如果平时说中文，subjectTr 和 bodyTr 留空字符串即可。",
      "3. 严禁在 body 正文末尾再拼一份【译文】，译文只放在 bodyTr 字段里。",
      customPrompt ? "4. 用户补充文风要求：" + customPrompt : "",
      '5. 请严格只输出合法 JSON 对象，不要输出任何额外解释或代码块，格式：{"fromName":"...","subject":"...","subjectTr":"","body":"...","bodyTr":""}'
    ].filter(Boolean);

    let userInstruction = "";
    if (replyToEmail) {
      userInstruction =
        "对方刚刚给你发了一封邮件：\n" +
        "主题：《" + (replyToEmail.subject || "无主题") + "》\n" +
        "正文：" + String(replyToEmail.body || "").slice(0, 800) + "\n\n" +
        "请你以邮件形式认真回信。" + (topic ? "\n补充方向：" + topic : "");
    } else if (isDaily) {
      userInstruction =
        "今天是 " + fmtDate(Date.now()) + " " + fmtClock(Date.now()) +
        "，请你给对方写一封今天的日常来信，分享近况、随想，或自然回应你们最近聊天里的事。";
    } else {
      userInstruction = topic
        ? "请围绕这个主题或情境给对方写一封邮件：" + topic
        : "请结合你们最近的聊天与当下心情，主动给对方写一封自然真诚的邮件。";
    }

    return [
      { role: "system", content: sysParts.join("\n\n") },
      { role: "user", content: userInstruction }
    ];
  }

  /* ======================== 聊天卡片样式 ======================== */
  function ensureCardStyles() {
    if (document.getElementById(CARD_STYLE_ID)) return;
    const style = document.createElement("style");
    style.id = CARD_STYLE_ID;
    style.textContent = `
      .roche-gmail-chat-card {
        display: block;
        width: 100%;
        min-width: 220px;
        max-width: 290px;
        text-align: left;
        background: #ffffff;
        border: 1px solid #e0e3eb;
        border-radius: 12px;
        padding: 12px 13px;
        color: #202124;
        cursor: pointer;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
        box-sizing: border-box;
      }
      .roche-gmail-chat-card__top {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        margin-bottom: 6px;
      }
      .roche-gmail-chat-card__brand {
        font-size: 11.5px;
        font-weight: 700;
        color: #ea4335;
      }
      .roche-gmail-chat-card__badge {
        font-size: 10.5px;
        padding: 2px 6px;
        border-radius: 6px;
        background: #e6f4ea;
        color: #137333;
      }
      .roche-gmail-chat-card__badge.is-local {
        background: #e8f0fe;
        color: #1967d2;
      }
      .roche-gmail-chat-card__subj {
        font-size: 14px;
        font-weight: 700;
        color: #1f1f1f;
        margin-bottom: 3px;
        line-height: 1.35;
      }
      .roche-gmail-chat-card__from {
        font-size: 11.5px;
        color: #5f6368;
        margin-bottom: 6px;
      }
      .roche-gmail-chat-card__snip {
        font-size: 12.5px;
        line-height: 1.5;
        color: #3c4043;
        word-break: break-word;
      }
      .roche-gmail-chat-card__tr {
        margin-top: 5px;
        padding-top: 5px;
        border-top: 1px dashed #e0e3eb;
        font-size: 12px;
        line-height: 1.45;
        color: #5f6368;
      }
      .roche-gmail-chat-card__foot {
        margin-top: 8px;
        font-size: 11px;
        color: #1a73e8;
        font-weight: 600;
      }
    `;
    document.head.appendChild(style);
  }

  function renderChatCardDom(container, message, roche) {
    ensureCardStyles();
    const d = message.cardData || {};
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "roche-gmail-chat-card";
    btn.innerHTML =
      '<div class="roche-gmail-chat-card__top">' +
      '  <span class="roche-gmail-chat-card__brand">✉ Gmail</span>' +
      '  <span class="roche-gmail-chat-card__badge' + (d.delivered ? "" : " is-local") + '">' +
      (d.delivered ? "✓ 已送达真实邮箱" : "信箱来信") +
      "</span>" +
      "</div>" +
      '<div class="roche-gmail-chat-card__subj"></div>' +
      '<div class="roche-gmail-chat-card__from"></div>' +
      '<div class="roche-gmail-chat-card__snip"></div>' +
      (d.trSnippet ? '<div class="roche-gmail-chat-card__tr"></div>' : "") +
      '<div class="roche-gmail-chat-card__foot">点击在 Gmail 中查看全文 →</div>';

    btn.querySelector(".roche-gmail-chat-card__subj").textContent = d.subject || "给你的一封信";
    btn.querySelector(".roche-gmail-chat-card__from").textContent =
      "发件人：" + (d.fromName || d.charName || "未知") + (d.dateLabel ? " · " + d.dateLabel : "");
    btn.querySelector(".roche-gmail-chat-card__snip").textContent = d.snippet || (message.modelText || "").slice(0, 100);
    if (d.trSnippet) {
      btn.querySelector(".roche-gmail-chat-card__tr").textContent = d.trSnippet;
    }

    btn.onclick = () => {
      if (roche && roche.chat && typeof roche.chat.dispatchCardAction === "function") {
        roche.chat.dispatchCardAction({
          conversationId: message.conversationId,
          messageId: message.id,
          action: "open_mail",
          payload: { mailId: d.mailId || "" }
        });
      }
    };
    container.replaceChildren(btn);
  }

  /* ======================== App 样式 ======================== */
  function buildAppStyles() {
    return `
      .roche-plugin-roche-gmail {
        position: relative;
        display: flex;
        flex-direction: column;
        width: 100%;
        height: 100%;
        min-width: 0;
        min-height: 0;
        overflow: hidden;
        background: #ffffff;
        color: #1f1f1f;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "PingFang SC", sans-serif;
        box-sizing: border-box;
      }
      .roche-plugin-roche-gmail * {
        box-sizing: border-box;
      }
      .roche-plugin-roche-gmail [hidden] {
        display: none !important;
      }
      .roche-plugin-roche-gmail .gm-topbar {
        flex: 0 0 auto;
        display: flex;
        align-items: center;
        gap: 8px;
        padding: 10px 14px 8px;
        background: #ffffff;
        border-bottom: 1px solid #eef1f6;
      }
      .roche-plugin-roche-gmail .gm-icon-btn {
        flex: 0 0 auto;
        width: 36px;
        height: 36px;
        border: 0;
        border-radius: 50%;
        background: transparent;
        color: #444746;
        font-size: 18px;
        cursor: pointer;
        display: inline-flex;
        align-items: center;
        justify-content: center;
      }
      .roche-plugin-roche-gmail .gm-icon-btn:active {
        background: #f1f3f4;
      }
      .roche-plugin-roche-gmail .gm-search-pill {
        flex: 1 1 auto;
        min-width: 0;
        display: flex;
        align-items: center;
        gap: 6px;
        height: 40px;
        padding: 0 12px;
        border-radius: 20px;
        background: #eef3fc;
      }
      .roche-plugin-roche-gmail .gm-search-input {
        flex: 1 1 auto;
        min-width: 0;
        border: 0;
        outline: none;
        background: transparent;
        font-size: 14px;
        color: #1f1f1f;
      }
      .roche-plugin-roche-gmail .gm-tabs {
        flex: 0 0 auto;
        display: flex;
        align-items: center;
        gap: 6px;
        padding: 8px 14px;
        overflow-x: auto;
        border-bottom: 1px solid #f1f3f4;
      }
      .roche-plugin-roche-gmail .gm-chip {
        flex: 0 0 auto;
        height: 30px;
        padding: 0 12px;
        border-radius: 15px;
        border: 1px solid #dadce0;
        background: #ffffff;
        color: #444746;
        font-size: 12.5px;
        font-weight: 500;
        cursor: pointer;
      }
      .roche-plugin-roche-gmail .gm-chip.is-active {
        border-color: #c2e7ff;
        background: #c2e7ff;
        color: #001d35;
        font-weight: 600;
      }
      .roche-plugin-roche-gmail .gm-nudge {
        flex: 0 0 auto;
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        padding: 9px 14px;
        background: #fef7e0;
        border-bottom: 1px solid #fde293;
        font-size: 12.5px;
        color: #7c4a03;
      }
      .roche-plugin-roche-gmail .gm-nudge button {
        flex: 0 0 auto;
        border: 0;
        border-radius: 14px;
        padding: 5px 11px;
        background: #ea4335;
        color: #fff;
        font-size: 12px;
        font-weight: 600;
        cursor: pointer;
      }
      .roche-plugin-roche-gmail .gm-busy-bar {
        flex: 0 0 auto;
        padding: 9px 14px;
        background: #e8f0fe;
        border-bottom: 1px solid #d2e3fc;
        font-size: 12.5px;
        color: #174ea6;
      }
      .roche-plugin-roche-gmail .gm-content {
        flex: 1 1 auto;
        min-height: 0;
        overflow-y: auto;
        padding-bottom: 84px;
      }
      .roche-plugin-roche-gmail .gm-empty {
        padding: 54px 24px;
        text-align: center;
        color: #5f6368;
        font-size: 14px;
        line-height: 1.7;
      }
      .roche-plugin-roche-gmail .gm-mail-row {
        display: flex;
        align-items: flex-start;
        gap: 12px;
        padding: 13px 16px;
        border-bottom: 1px solid #f1f3f4;
        cursor: pointer;
        background: #ffffff;
      }
      .roche-plugin-roche-gmail .gm-mail-row:active {
        background: #f6f8fc;
      }
      .roche-plugin-roche-gmail .gm-avatar {
        flex: 0 0 auto;
        width: 40px;
        height: 40px;
        border-radius: 50%;
        color: #ffffff;
        font-size: 16px;
        font-weight: 700;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        overflow: hidden;
      }
      .roche-plugin-roche-gmail .gm-avatar img {
        width: 100%;
        height: 100%;
        object-fit: cover;
      }
      .roche-plugin-roche-gmail .gm-mail-mid {
        flex: 1 1 auto;
        min-width: 0;
      }
      .roche-plugin-roche-gmail .gm-mail-line1 {
        display: flex;
        align-items: baseline;
        justify-content: space-between;
        gap: 8px;
      }
      .roche-plugin-roche-gmail .gm-mail-sender {
        font-size: 14.5px;
        color: #1f1f1f;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .roche-plugin-roche-gmail .gm-mail-row.is-unread .gm-mail-sender,
      .roche-plugin-roche-gmail .gm-mail-row.is-unread .gm-mail-subj {
        font-weight: 700;
      }
      .roche-plugin-roche-gmail .gm-mail-time {
        flex: 0 0 auto;
        font-size: 11.5px;
        color: #5f6368;
      }
      .roche-plugin-roche-gmail .gm-mail-subj {
        margin-top: 2px;
        font-size: 13.5px;
        color: #1f1f1f;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .roche-plugin-roche-gmail .gm-mail-snip {
        margin-top: 2px;
        font-size: 12.5px;
        color: #5f6368;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .roche-plugin-roche-gmail .gm-star-btn {
        flex: 0 0 auto;
        border: 0;
        background: transparent;
        font-size: 18px;
        color: #9aa0a6;
        padding: 4px;
        cursor: pointer;
      }
      .roche-plugin-roche-gmail .gm-star-btn.is-on {
        color: #fbbc04;
      }
      .roche-plugin-roche-gmail .gm-fab-wrap {
        position: absolute;
        right: 16px;
        bottom: 18px;
        display: flex;
        gap: 10px;
        z-index: 5;
      }
      .roche-plugin-roche-gmail .gm-fab {
        height: 44px;
        padding: 0 16px;
        border: 0;
        border-radius: 14px;
        background: #c2e7ff;
        color: #001d35;
        font-size: 13.5px;
        font-weight: 600;
        box-shadow: 0 2px 8px rgba(0, 0, 0, 0.14);
        cursor: pointer;
        display: inline-flex;
        align-items: center;
        gap: 6px;
      }
      .roche-plugin-roche-gmail .gm-fab.is-secondary {
        background: #ffffff;
        color: #1f1f1f;
        border: 1px solid #dadce0;
      }
      .roche-plugin-roche-gmail .gm-detail {
        position: absolute;
        inset: 0;
        background: #ffffff;
        z-index: 10;
        display: flex;
        flex-direction: column;
      }
      .roche-plugin-roche-gmail .gm-detail-body {
        flex: 1 1 auto;
        min-height: 0;
        overflow-y: auto;
        padding: 16px;
      }
      .roche-plugin-roche-gmail .gm-detail-subj {
        margin: 0;
        font-size: 20px;
        font-weight: 700;
        line-height: 1.35;
      }
      .roche-plugin-roche-gmail .gm-badges {
        display: flex;
        flex-wrap: wrap;
        gap: 6px;
        margin: 10px 0 14px;
      }
      .roche-plugin-roche-gmail .gm-badge {
        font-size: 11.5px;
        padding: 3px 8px;
        border-radius: 6px;
        background: #f1f3f4;
        color: #444746;
      }
      .roche-plugin-roche-gmail .gm-badge.is-real {
        background: #e6f4ea;
        color: #137333;
      }
      .roche-plugin-roche-gmail .gm-badge.is-card {
        background: #e8f0fe;
        color: #1967d2;
      }
      .roche-plugin-roche-gmail .gm-badge.is-fail {
        background: #fce8e6;
        color: #c5221f;
      }
      .roche-plugin-roche-gmail .gm-sender-row {
        display: flex;
        align-items: center;
        gap: 10px;
        padding-bottom: 14px;
        border-bottom: 1px solid #f1f3f4;
      }
      .roche-plugin-roche-gmail .gm-paper {
        margin-top: 16px;
        font-size: 15px;
        line-height: 1.85;
        white-space: pre-wrap;
        word-break: break-word;
        color: #202124;
      }
      .roche-plugin-roche-gmail .gm-tr-box {
        margin-top: 18px;
        padding: 14px;
        border-radius: 10px;
        background: #f6f8fc;
        border: 1px solid #e0e3eb;
      }
      .roche-plugin-roche-gmail .gm-tr-title {
        font-size: 12px;
        font-weight: 700;
        color: #1a73e8;
        margin-bottom: 6px;
      }
      .roche-plugin-roche-gmail .gm-tr-text {
        font-size: 14px;
        line-height: 1.75;
        white-space: pre-wrap;
        color: #3c4043;
      }
      .roche-plugin-roche-gmail .gm-detail-actions {
        flex: 0 0 auto;
        display: flex;
        flex-wrap: wrap;
        gap: 8px;
        padding: 10px 14px 14px;
        border-top: 1px solid #eef1f6;
        background: #ffffff;
      }
      .roche-plugin-roche-gmail .gm-btn {
        height: 36px;
        padding: 0 14px;
        border-radius: 18px;
        border: 1px solid #dadce0;
        background: #ffffff;
        color: #1f1f1f;
        font-size: 13px;
        font-weight: 500;
        cursor: pointer;
      }
      .roche-plugin-roche-gmail .gm-btn.is-primary {
        border-color: #1a73e8;
        background: #1a73e8;
        color: #ffffff;
      }
      .roche-plugin-roche-gmail .gm-btn.is-danger {
        border-color: #fad2cf;
        color: #c5221f;
      }
      .roche-plugin-roche-gmail .gm-btn:disabled {
        opacity: 0.5;
        cursor: default;
      }
      .roche-plugin-roche-gmail .gm-modal-mask {
        position: absolute;
        inset: 0;
        z-index: 20;
        background: rgba(0, 0, 0, 0.36);
        display: flex;
        align-items: flex-end;
        justify-content: center;
      }
      .roche-plugin-roche-gmail .gm-modal-sheet {
        width: 100%;
        max-height: 88%;
        background: #ffffff;
        border-radius: 18px 18px 0 0;
        display: flex;
        flex-direction: column;
        overflow: hidden;
      }
      .roche-plugin-roche-gmail .gm-modal-head {
        flex: 0 0 auto;
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 14px 16px;
        border-bottom: 1px solid #eef1f6;
        font-size: 15.5px;
        font-weight: 700;
      }
      .roche-plugin-roche-gmail .gm-modal-body {
        flex: 1 1 auto;
        min-height: 0;
        overflow-y: auto;
        padding: 14px 16px 22px;
      }
      .roche-plugin-roche-gmail .gm-field {
        margin-bottom: 12px;
      }
      .roche-plugin-roche-gmail .gm-field label {
        display: block;
        font-size: 12.5px;
        font-weight: 600;
        color: #444746;
        margin-bottom: 5px;
      }
      .roche-plugin-roche-gmail .gm-input,
      .roche-plugin-roche-gmail .gm-select,
      .roche-plugin-roche-gmail .gm-textarea {
        width: 100%;
        padding: 9px 11px;
        border: 1px solid #dadce0;
        border-radius: 10px;
        font-size: 14px;
        font-family: inherit;
        color: #1f1f1f;
        background: #ffffff;
      }
      .roche-plugin-roche-gmail .gm-textarea {
        min-height: 84px;
        resize: vertical;
      }
      .roche-plugin-roche-gmail .gm-check {
        display: flex;
        align-items: flex-start;
        gap: 8px;
        margin-bottom: 10px;
        font-size: 13px;
        line-height: 1.45;
        color: #3c4043;
        cursor: pointer;
      }
      .roche-plugin-roche-gmail .gm-guide {
        margin-top: 14px;
        padding: 12px;
        border-radius: 10px;
        background: #f6f8fc;
        border: 1px solid #e0e3eb;
        font-size: 12.5px;
        line-height: 1.65;
        color: #3c4043;
      }
      .roche-plugin-roche-gmail .gm-copy-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        margin-top: 6px;
        padding: 5px 8px;
        border-radius: 6px;
        background: #ffffff;
        border: 1px solid #e0e3eb;
      }
      .roche-plugin-roche-gmail .gm-copy-btn {
        border: 0;
        border-radius: 6px;
        padding: 3px 9px;
        background: #e8f0fe;
        color: #1967d2;
        font-size: 11.5px;
        font-weight: 600;
        cursor: pointer;
      }
    `;
  }

  /* ======================== 注册 Roche 插件 ======================== */
  window.RochePlugin.register({
    id: PLUGIN_ID,
    name: "Gmail 角色真实邮箱",
    version: "1.0.2",

    /* ---- 主聊天工具与 Gmail 特殊消息卡片 ---- */
    chat: {
      promptOnly:
        "当用户要求你发一封邮件、写信，或者你在对话中决定给用户寄一封邮件时，请调用 roche-gmail:send_email 工具真正发送邮件（可自拟发件人署名；若你平时使用外语，请在 body 写外语并在 bodyTr 附中文译文）。发完后直接自然回应即可。",

      tools: [
        {
          id: "send_email",
          description:
            "向用户的真实邮箱发送一封角色邮件，并在当前聊天中留下一张可点击查看全文的 Gmail 邮件卡片。",
          parameters: {
            subject: "string",
            body: "string",
            fromName: "string",
            subjectTr: "string",
            bodyTr: "string"
          },
          async execute(args, ctx, roche) {
            const subject = String((args && args.subject) || "给你的一封信").trim();
            const rawBody = String((args && args.body) || "").trim();
            if (!rawBody) {
              return { ok: false, error: "邮件正文不能为空" };
            }
            const split = splitInlineTr(rawBody);
            const contact = (ctx && ctx.contact) || {};
            const charFormal = contact.name || contact.handle || "角色";
            const charDisplay = contact.handle || contact.name || "角色";
            const fromName = String((args && args.fromName) || charDisplay).trim() || charDisplay;
            const nowMs = Date.now();

            const settings = await loadSettings(roche);
            const mailObj = {
              id: uid("mail"),
              folder: "inbox",
              conversationId: (ctx && ctx.conversationId) || contact.conversationId || "",
              charId: contact.id || "",
              charName: charFormal,
              charHandle: charDisplay,
              avatar: contact.avatar || "",
              fromName,
              toEmail: settings.toEmail || "",
              subject,
              subjectTr: String((args && args.subjectTr) || "").trim(),
              body: split.body,
              bodyTr: String((args && args.bodyTr) || split.tr || "").trim(),
              at: nowMs,
              dateLabel: fmtDate(nowMs) + " " + fmtClock(nowMs),
              unread: true,
              starred: false,
              delivered: false,
              deliverError: "",
              cardCreated: false,
              memoryWritten: false,
              source: "chat_tool"
            };

            if (isEmailJsConfigured(settings)) {
              try {
                await sendViaEmailJs(settings, mailObj);
                mailObj.delivered = true;
                if (roche && roche.ui && typeof roche.ui.toast === "function") {
                  roche.ui.toast("✉️ 「" + mailObj.fromName + "」的真实邮件已送达 " + settings.toEmail);
                }
              } catch (err) {
                mailObj.deliverError = (err && err.message) || "真实投递失败";
                if (roche && roche.ui && typeof roche.ui.toast === "function") {
                  roche.ui.toast("⚠ 真实邮件投递失败：" + mailObj.deliverError);
                }
              }
            } else {
              mailObj.deliverError = "未配置 EmailJS";
              if (roche && roche.ui && typeof roche.ui.toast === "function") {
                roche.ui.toast("⚠ 请先打开 Gmail App 保存一次 EmailJS 配置，才能同步发真实邮件");
              }
            }

            if (ctx && ctx.conversationId && roche.chat && typeof roche.chat.createCard === "function") {
              try {
                const cardPayload = buildCardPayload(mailObj);
                await roche.chat.createCard({
                  conversationId: ctx.conversationId,
                  messageType: CARD_TYPE_ID,
                  isMe: false,
                  senderId: contact.id || undefined,
                  cardData: cardPayload.cardData,
                  modelText: cardPayload.modelText,
                  timestamp: nowMs
                });
                mailObj.cardCreated = true;
              } catch (cardErr) {
                console.warn("[roche-gmail] createCard 失败:", cardErr);
              }
            }

            const emails = await loadEmails(roche);
            emails.unshift(mailObj);
            await saveEmails(roche, emails);

            return {
              ok: true,
              mailId: mailObj.id,
              fromName: mailObj.fromName,
              subject: mailObj.subject,
              deliveredToRealInbox: mailObj.delivered,
              deliverError: mailObj.deliverError || "",
              cardSavedInChat: mailObj.cardCreated
            };
          }
        }
      ],

      messageTypes: [
        {
          id: CARD_TYPE_ID,
          name: "Gmail 邮件卡片",
          scope: { conversationTypes: ["direct", "group"] },
          mount(container, message, roche) {
            renderChatCardDom(container, message, roche);
          },
          update(container, message, roche) {
            renderChatCardDom(container, message, roche);
          },
          unmount(container) {
            container.replaceChildren();
          },
          async onAction(message, action, payload, roche) {
            if (action === "open_mail") {
              const mailId = (payload && payload.mailId) || (message.cardData && message.cardData.mailId) || "";
              if (mailId) {
                writeSharedMirror(STORAGE_KEYS.PENDING_OPEN_MAIL, mailId);
                if (roche && roche.storage) {
                  try { await roche.storage.set(STORAGE_KEYS.PENDING_OPEN_MAIL, mailId); } catch (_) {}
                }
              }
              if (roche && roche.ui && typeof roche.ui.openApp === "function") {
                roche.ui.openApp(APP_ID);
              }
            }
          }
        }
      ]
    },

    /* ---- Gmail 全屏插件 App ---- */
    apps: [
      {
        id: APP_ID,
        name: "Gmail",
        icon: "mail",
        iconImage: "",

        async mount(container, roche) {
          let styleEl = document.getElementById(STYLE_ID);
          if (!styleEl) {
            styleEl = document.createElement("style");
            styleEl.id = STYLE_ID;
            styleEl.textContent = buildAppStyles();
            document.head.appendChild(styleEl);
          }

          let unmounted = false;
          let settings = await loadSettings(roche);
          let emails = await loadEmails(roche);
          let characters = [];
          try {
            characters = (await roche.character.list()) || [];
          } catch (_) {
            characters = [];
          }

          const ui = {
            folder: "inbox",
            search: "",
            activeMailId: "",
            busyText: ""
          };

          container.innerHTML =
            '<div class="roche-plugin-roche-gmail">' +
            '  <header class="gm-topbar">' +
            '    <button class="gm-icon-btn" id="gm-back" type="button" title="返回">←</button>' +
            '    <div class="gm-search-pill">' +
            '      <span>🔍</span>' +
            '      <input id="gm-search" class="gm-search-input" type="search" placeholder="在 Gmail 中搜索邮件">' +
            '    </div>' +
            '    <button class="gm-icon-btn" id="gm-settings" type="button" title="设置">⚙</button>' +
            '  </header>' +
            '  <div class="gm-tabs" id="gm-tabs">' +
            '    <button class="gm-chip is-active" data-folder="inbox" type="button">收件箱</button>' +
            '    <button class="gm-chip" data-folder="sent" type="button">已发送</button>' +
            '    <button class="gm-chip" data-folder="starred" type="button">已加星标</button>' +
            '  </div>' +
            '  <div class="gm-nudge" id="gm-nudge" hidden>' +
            '    <span>还没配置 EmailJS，填好即可发到你的真实邮箱</span>' +
            '    <button id="gm-nudge-btn" type="button">去配置</button>' +
            '  </div>' +
            '  <div class="gm-busy-bar" id="gm-busy" hidden></div>' +
            '  <main class="gm-content" id="gm-list"></main>' +
            '  <div class="gm-fab-wrap">' +
            '    <button class="gm-fab is-secondary" id="gm-fab-write" type="button">✏️ 写信</button>' +
            '    <button class="gm-fab" id="gm-fab-receive" type="button">✨ 请 TA 写信</button>' +
            '  </div>' +
            '  <section class="gm-detail" id="gm-detail" hidden></section>' +
            '  <div class="gm-modal-mask" id="gm-modal" hidden></div>' +
            "</div>";

          const root = container.firstElementChild;
          const q = (sel) => root.querySelector(sel);

          function setBusy(text) {
            ui.busyText = text || "";
            const bar = q("#gm-busy");
            if (!bar) return;
            bar.hidden = !ui.busyText;
            bar.textContent = ui.busyText;
          }

          function findChar(charId) {
            return characters.find((c) => c.id === charId) || null;
          }

          function renderAvatarEl(name, avatarUrl, seedId) {
            const av = document.createElement("div");
            av.className = "gm-avatar";
            av.style.background = colorForId(seedId || name);
            if (avatarUrl) {
              const img = document.createElement("img");
              img.src = avatarUrl;
              img.alt = "";
              av.appendChild(img);
            } else {
              av.textContent = String(name || "?").slice(0, 1).toUpperCase();
            }
            return av;
          }

          function renderList() {
            if (unmounted) return;
            q("#gm-nudge").hidden = isEmailJsConfigured(settings);
            root.querySelectorAll("#gm-tabs .gm-chip").forEach((b) => {
              b.classList.toggle("is-active", b.dataset.folder === ui.folder);
            });

            const kw = ui.search.trim().toLowerCase();
            const filtered = emails.filter((m) => {
              if (ui.folder === "starred" && !m.starred) return false;
              if (ui.folder === "inbox" && m.folder !== "inbox") return false;
              if (ui.folder === "sent" && m.folder !== "sent") return false;
              if (kw) {
                const hay = [m.fromName, m.charName, m.subject, m.body, m.bodyTr].join(" ").toLowerCase();
                if (!hay.includes(kw)) return false;
              }
              return true;
            });

            const listEl = q("#gm-list");
            if (!filtered.length) {
              listEl.innerHTML =
                '<div class="gm-empty">这里暂时还没有邮件。<br>点右下角 <b>「✨ 请 TA 写信」</b>，或者直接在聊天里让角色给你发封邮件试试吧！</div>';
              return;
            }

            const frag = document.createDocumentFragment();
            filtered.forEach((m) => {
              const row = document.createElement("div");
              row.className = "gm-mail-row" + (m.unread ? " is-unread" : "");
              const av = renderAvatarEl(m.fromName || m.charName, m.avatar, m.charId || m.id);
              const mid = document.createElement("div");
              mid.className = "gm-mail-mid";

              const line1 = document.createElement("div");
              line1.className = "gm-mail-line1";
              const sender = document.createElement("span");
              sender.className = "gm-mail-sender";
              sender.textContent = m.folder === "sent" ? ("致 " + (m.charHandle || m.charName || "角色")) : (m.fromName || m.charName || "未知");
              const tm = document.createElement("span");
              tm.className = "gm-mail-time";
              tm.textContent = fmtMonthDay(m.at) + " " + fmtClock(m.at);
              line1.append(sender, tm);

              const subj = document.createElement("div");
              subj.className = "gm-mail-subj";
              subj.textContent = m.subject || "(无主题)";

              const snip = document.createElement("div");
              snip.className = "gm-mail-snip";
              snip.textContent = String(m.body || "").replace(/\s+/g, " ").slice(0, 70);

              mid.append(line1, subj, snip);

              const star = document.createElement("button");
              star.type = "button";
              star.className = "gm-star-btn" + (m.starred ? " is-on" : "");
              star.textContent = m.starred ? "★" : "☆";
              star.onclick = async (e) => {
                e.stopPropagation();
                m.starred = !m.starred;
                await saveEmails(roche, emails);
                renderList();
              };

              row.onclick = () => openDetail(m.id);
              row.append(av, mid, star);
              frag.appendChild(row);
            });
            listEl.replaceChildren(frag);
          }

          function openDetail(mailId) {
            const mail = emails.find((m) => m.id === mailId);
            if (!mail) return;
            ui.activeMailId = mailId;
            if (mail.unread) {
              mail.unread = false;
              saveEmails(roche, emails).catch(() => {});
              renderList();
            }

            const detail = q("#gm-detail");
            detail.hidden = false;
            detail.innerHTML =
              '<header class="gm-topbar">' +
              '  <button class="gm-icon-btn" id="gd-back" type="button">←</button>' +
              '  <div style="flex:1;font-size:15px;font-weight:600;">邮件详情</div>' +
              '  <button class="gm-icon-btn" id="gd-star" type="button">' + (mail.starred ? "★" : "☆") + "</button>" +
              '  <button class="gm-icon-btn" id="gd-del" type="button" title="删除">🗑</button>' +
              "</header>" +
              '<div class="gm-detail-body">' +
              '  <h1 class="gm-detail-subj" id="gd-subj"></h1>' +
              '  <div class="gm-badges" id="gd-badges"></div>' +
              '  <div class="gm-sender-row" id="gd-sender-row"></div>' +
              '  <div class="gm-paper" id="gd-paper"></div>' +
              '  <div class="gm-tr-box" id="gd-tr" hidden>' +
              '    <div class="gm-tr-title">🌐 中文译文</div>' +
              '    <div class="gm-tr-text" id="gd-tr-text"></div>' +
              "  </div>" +
              "</div>" +
              '<div class="gm-detail-actions">' +
              '  <button class="gm-btn is-primary" id="gd-reply" type="button">↩ 回复 TA</button>' +
              '  <button class="gm-btn" id="gd-resend" type="button">📨 重发真实邮箱</button>' +
              '  <button class="gm-btn" id="gd-send-card" type="button">💬 补发聊天卡片</button>' +
              '  <button class="gm-btn" id="gd-write-mem" type="button">🧠 写入主记忆</button>' +
              "</div>";

            detail.querySelector("#gd-subj").textContent = mail.subject || "(无主题)";
            const badges = detail.querySelector("#gd-badges");
            const badgeList = [
              { cls: "", text: mail.folder === "sent" ? "已发送" : "收件箱" },
              mail.delivered ? { cls: "is-real", text: "✓ 已送达真实邮箱" } : null,
              mail.deliverError ? { cls: "is-fail", text: "⚠ " + mail.deliverError } : null,
              mail.cardCreated ? { cls: "is-card", text: "💬 聊天卡片已留存" } : null,
              mail.memoryWritten ? { cls: "is-card", text: "🧠 已记入主记忆" } : null
            ].filter(Boolean);
            badgeList.forEach((b) => {
              const span = document.createElement("span");
              span.className = "gm-badge " + b.cls;
              span.textContent = b.text;
              badges.appendChild(span);
            });

            const sRow = detail.querySelector("#gd-sender-row");
            sRow.appendChild(renderAvatarEl(mail.fromName || mail.charName, mail.avatar, mail.charId || mail.id));
            const sMeta = document.createElement("div");
            sMeta.innerHTML =
              '<div style="font-size:14.5px;font-weight:600;" id="gd-s-name"></div>' +
              '<div style="font-size:12px;color:#5f6368;" id="gd-s-time"></div>';
            sMeta.querySelector("#gd-s-name").textContent =
              mail.folder === "sent" ? "我 → " + (mail.charHandle || mail.charName || "角色") : (mail.fromName || mail.charName || "未知");
            sMeta.querySelector("#gd-s-time").textContent = mail.dateLabel || (fmtDate(mail.at) + " " + fmtClock(mail.at));
            sRow.appendChild(sMeta);

            detail.querySelector("#gd-paper").textContent = mail.body || "";
            if (mail.bodyTr || mail.subjectTr) {
              detail.querySelector("#gd-tr").hidden = false;
              detail.querySelector("#gd-tr-text").textContent =
                (mail.subjectTr ? mail.subjectTr + "\n\n" : "") + (mail.bodyTr || "");
            }

            detail.querySelector("#gd-back").onclick = () => {
              ui.activeMailId = "";
              detail.hidden = true;
            };
            detail.querySelector("#gd-star").onclick = async () => {
              mail.starred = !mail.starred;
              await saveEmails(roche, emails);
              openDetail(mail.id);
              renderList();
            };
            detail.querySelector("#gd-del").onclick = async () => {
              const ok = await roche.ui.confirm({
                title: "删除这封邮件？",
                message: "仅从插件收件箱删除，不会撤回已发到现实邮箱的邮件或聊天卡片。"
              });
              if (!ok) return;
              emails = emails.filter((x) => x.id !== mail.id);
              await saveEmails(roche, emails);
              ui.activeMailId = "";
              detail.hidden = true;
              renderList();
              roche.ui.toast("已删除邮件");
            };
            detail.querySelector("#gd-reply").onclick = () => openComposeModal(mail);
            detail.querySelector("#gd-resend").onclick = async () => {
              if (!isEmailJsConfigured(settings)) {
                roche.ui.toast("请先配置 EmailJS");
                openSettingsModal();
                return;
              }
              setBusy("正在投递到你的真实邮箱…");
              try {
                await sendViaEmailJs(settings, mail);
                mail.delivered = true;
                mail.deliverError = "";
                await saveEmails(roche, emails);
                openDetail(mail.id);
                roche.ui.toast("✓ 已成功送达 " + settings.toEmail);
              } catch (e) {
                mail.deliverError = (e && e.message) || "投递失败";
                await saveEmails(roche, emails);
                openDetail(mail.id);
                roche.ui.toast(mail.deliverError);
              } finally {
                setBusy("");
              }
            };
            detail.querySelector("#gd-send-card").onclick = async () => {
              const targetConv = mail.conversationId || (findChar(mail.charId) && findChar(mail.charId).conversationId) || "";
              if (!targetConv || !roche.chat || typeof roche.chat.createCard !== "function") {
                roche.ui.toast("未找到对应的角色会话，无法发送卡片");
                return;
              }
              try {
                const payload = buildCardPayload(mail);
                await roche.chat.createCard({
                  conversationId: targetConv,
                  messageType: CARD_TYPE_ID,
                  isMe: mail.folder === "sent",
                  senderId: mail.folder === "sent" ? undefined : (mail.charId || undefined),
                  cardData: payload.cardData,
                  modelText: payload.modelText
                });
                mail.cardCreated = true;
                await saveEmails(roche, emails);
                openDetail(mail.id);
                roche.ui.toast("💬 已将 Gmail 卡片发入聊天");
              } catch (e) {
                roche.ui.toast("发送卡片失败：" + ((e && e.message) || "未知错误"));
              }
            };
            detail.querySelector("#gd-write-mem").onclick = async () => {
              const targetConv = mail.conversationId || (findChar(mail.charId) && findChar(mail.charId).conversationId) || "";
              if (!targetConv) {
                roche.ui.toast("未找到该角色的会话 ID");
                return;
              }
              const ok = await roche.ui.confirm({
                title: "写入 Roche 主事实记忆？",
                message: "注意：这会写入 Roche 主记忆库，卸载本插件时不会自动删除这条主记忆。确定要写入吗？"
              });
              if (!ok) return;
              try {
                const snippet = String(mail.body || "").replace(/\s+/g, " ").slice(0, 180);
                await roche.memory.write({
                  conversationId: targetConv,
                  summaryText: (mail.folder === "sent" ? "我给" + mail.charName : mail.fromName) + "发了一封主题为《" + mail.subject + "》的邮件：" + snippet,
                  who: [mail.folder === "sent" ? "用户" : mail.charName],
                  action: "收发电子邮件《" + mail.subject + "》",
                  when: mail.dateLabel || fmtDate(mail.at),
                  where: "Gmail 邮箱",
                  source: "plugin"
                });
                mail.memoryWritten = true;
                await saveEmails(roche, emails);
                openDetail(mail.id);
                roche.ui.toast("🧠 已写入 Roche 主事实记忆");
              } catch (e) {
                roche.ui.toast("写入主记忆失败：" + ((e && e.message) || "未知错误"));
              }
            };
          }

          function closeModal() {
            const m = q("#gm-modal");
            m.hidden = true;
            m.replaceChildren();
          }

          function openModal(title, bodyHtml, onReady) {
            const m = q("#gm-modal");
            m.hidden = false;
            m.innerHTML =
              '<div class="gm-modal-sheet">' +
              '  <div class="gm-modal-head"><span id="gm-m-title"></span><button class="gm-icon-btn" id="gm-m-close" type="button">✕</button></div>' +
              '  <div class="gm-modal-body">' + bodyHtml + "</div>" +
              "</div>";
            m.querySelector("#gm-m-title").textContent = title;
            m.querySelector("#gm-m-close").onclick = closeModal;
            m.onclick = (e) => { if (e.target === m) closeModal(); };
            if (typeof onReady === "function") onReady(m);
          }

          /* ---- 生成并投递角色邮件 ---- */
          async function generateAndDeliver(opts) {
            const charObj = findChar(opts.charId) || characters[0];
            if (!charObj) {
              roche.ui.toast("当前还没有可用角色");
              return;
            }
            const charDisplay = charObj.handle || charObj.name || "角色";
            setBusy("正在读取「" + charDisplay + "」的人设、记忆与最近 50 条聊天…");
            try {
              const ctxData = await gatherCharacterContext(roche, charObj, opts.includeChatContext !== false);
              const messages = buildEmailMessages({
                charObj,
                ctxData,
                senderNameMode: opts.senderNameMode || "char_choice",
                topic: opts.topic || "",
                replyToEmail: opts.replyToEmail || null,
                isDaily: Boolean(opts.isDaily),
                customPrompt: settings.customPrompt || ""
              });

              setBusy("「" + charDisplay + "」正在写信中…");
              const aiRes = await roche.ai.chat({ messages, temperature: 0.8 });
              const parsed = parseAiEmailJson(aiRes && aiRes.text, charDisplay);
              if (!parsed || !parsed.body) {
                roche.ui.toast("模型未返回有效邮件内容，请重试");
                return;
              }

              const nowMs = Date.now();
              const mailObj = {
                id: uid("mail"),
                folder: "inbox",
                conversationId: charObj.conversationId || "",
                charId: charObj.id,
                charName: charObj.name || charDisplay,
                charHandle: charDisplay,
                avatar: charObj.avatar || "",
                fromName: opts.senderNameMode === "fixed" ? (charObj.name || charDisplay) : parsed.fromName,
                toEmail: settings.toEmail || "",
                subject: parsed.subject,
                subjectTr: parsed.subjectTr || "",
                body: parsed.body,
                bodyTr: parsed.bodyTr || "",
                at: nowMs,
                dateLabel: fmtDate(nowMs) + " " + fmtClock(nowMs),
                unread: true,
                starred: false,
                delivered: false,
                deliverError: "",
                cardCreated: false,
                memoryWritten: false,
                source: opts.isDaily ? "daily" : "manual"
              };

              if (opts.sendReal && isEmailJsConfigured(settings)) {
                setBusy("正在通过 EmailJS 投递到你的真实邮箱…");
                try {
                  await sendViaEmailJs(settings, mailObj);
                  mailObj.delivered = true;
                } catch (err) {
                  mailObj.deliverError = (err && err.message) || "真实投递失败";
                }
              }

              if (opts.syncCardToChat !== false && charObj.conversationId && roche.chat && typeof roche.chat.createCard === "function") {
                try {
                  const cardPayload = buildCardPayload(mailObj);
                  await roche.chat.createCard({
                    conversationId: charObj.conversationId,
                    messageType: CARD_TYPE_ID,
                    isMe: false,
                    senderId: charObj.id,
                    cardData: cardPayload.cardData,
                    modelText: cardPayload.modelText,
                    timestamp: nowMs
                  });
                  mailObj.cardCreated = true;
                } catch (cardErr) {
                  console.warn("[roche-gmail] createCard 失败:", cardErr);
                }
              }

              emails.unshift(mailObj);
              await saveEmails(roche, emails);
              ui.folder = "inbox";
              renderList();
              openDetail(mailObj.id);
              roche.ui.toast(
                mailObj.delivered
                  ? "✉️ 邮件已真实送达" + (mailObj.cardCreated ? "，聊天卡片已留存" : "")
                  : "✉️ 已收到「" + mailObj.fromName + "」的来信" + (mailObj.cardCreated ? "（聊天卡片已留存）" : "")
              );
            } catch (e) {
              roche.ui.toast("写信失败：" + ((e && e.message) || "未知错误"));
            } finally {
              setBusy("");
            }
          }

          /* ---- 弹窗：请角色写信 ---- */
          function openRequestModal() {
            if (!characters.length) {
              roche.ui.toast("请先在 Roche 中创建角色");
              return;
            }
            const optsHtml = characters
              .map((c) => '<option value="' + escHtml(c.id) + '">' + escHtml(c.handle || c.name) + "</option>")
              .join("");
            const configured = isEmailJsConfigured(settings);
            openModal(
              "✨ 请角色给我写一封真实邮件",
              '<div class="gm-field"><label>选择写信角色</label><select id="rq-char" class="gm-select">' + optsHtml + "</select></div>" +
              '<div class="gm-field"><label>发件人显示名称</label><select id="rq-from" class="gm-select">' +
              '  <option value="char_choice">由角色自行拟定称呼/署名（推荐）</option>' +
              '  <option value="fixed">固定显示角色原名</option>' +
              "</select></div>" +
              '<div class="gm-field"><label>主题或情境提示（可选，留空由角色自由发挥）</label>' +
              '  <textarea id="rq-topic" class="gm-textarea" placeholder="例：雨夜想你了随便聊聊近况 / 顺着刚聊完的话题写一封长信…"></textarea></div>' +
              '<label class="gm-check"><input id="rq-real" type="checkbox"' + (configured ? " checked" : "") + "><span>生成后通过 EmailJS 投递到我的真实邮箱" + (configured ? "（" + escHtml(settings.toEmail) + "）" : "（未配置）") + "</span></label>" +
              '<label class="gm-check"><input id="rq-ctx" type="checkbox"' + (settings.includeChatContext !== false ? " checked" : "") + "><span>附带最近 50 条私聊上下文</span></label>" +
              '<label class="gm-check"><input id="rq-card" type="checkbox"' + (settings.syncCardToChat !== false ? " checked" : "") + "><span>发信后在聊天中留存 Gmail 邮件卡片（推荐）</span></label>" +
              '<button id="rq-go" class="gm-btn is-primary" type="button" style="width:100%;margin-top:6px;">✨ 开始写信并发送</button>',
              (m) => {
                m.querySelector("#rq-go").onclick = () => {
                  const payload = {
                    charId: m.querySelector("#rq-char").value,
                    senderNameMode: m.querySelector("#rq-from").value,
                    topic: m.querySelector("#rq-topic").value.trim(),
                    sendReal: m.querySelector("#rq-real").checked,
                    includeChatContext: m.querySelector("#rq-ctx").checked,
                    syncCardToChat: m.querySelector("#rq-card").checked
                  };
                  closeModal();
                  generateAndDeliver(payload);
                };
              }
            );
          }

          /* ---- 弹窗：用户给角色写信 / 回信 ---- */
          function openComposeModal(replyToMail) {
            if (!characters.length) {
              roche.ui.toast("请先在 Roche 中创建角色");
              return;
            }
            const presetCharId = replyToMail ? replyToMail.charId : characters[0].id;
            const presetSubj = replyToMail ? "Re: " + String(replyToMail.subject || "").replace(/^Re:\s*/i, "") : "";
            const optsHtml = characters
              .map((c) => '<option value="' + escHtml(c.id) + '"' + (c.id === presetCharId ? " selected" : "") + ">" + escHtml(c.handle || c.name) + "</option>")
              .join("");

            openModal(
              "✏️ 给角色写邮件",
              '<div class="gm-field"><label>收件角色</label><select id="cp-char" class="gm-select">' + optsHtml + "</select></div>" +
              '<div class="gm-field"><label>主题</label><input id="cp-subj" class="gm-input" value="' + escHtml(presetSubj) + '" placeholder="邮件主题"></div>' +
              '<div class="gm-field"><label>正文</label><textarea id="cp-body" class="gm-textarea" style="min-height:120px;" placeholder="写下你想寄给 TA 的话…"></textarea></div>' +
              '<label class="gm-check"><input id="cp-card" type="checkbox"' + (settings.syncCardToChat !== false ? " checked" : "") + "><span>发信后在聊天中留存 Gmail 卡片</span></label>" +
              '<label class="gm-check"><input id="cp-reply" type="checkbox" checked><span>发送后立刻请 TA 给我回信</span></label>' +
              '<button id="cp-go" class="gm-btn is-primary" type="button" style="width:100%;margin-top:6px;">➤ 发送邮件</button>',
              (m) => {
                m.querySelector("#cp-go").onclick = async () => {
                  const charId = m.querySelector("#cp-char").value;
                  const charObj = findChar(charId);
                  const subj = m.querySelector("#cp-subj").value.trim() || "(无主题)";
                  const body = m.querySelector("#cp-body").value.trim();
                  if (!body) {
                    roche.ui.toast("请先填写正文");
                    return;
                  }
                  const nowMs = Date.now();
                  const sentMail = {
                    id: uid("sent"),
                    folder: "sent",
                    conversationId: (charObj && charObj.conversationId) || "",
                    charId,
                    charName: (charObj && charObj.name) || "角色",
                    charHandle: (charObj && (charObj.handle || charObj.name)) || "角色",
                    avatar: (charObj && charObj.avatar) || "",
                    fromName: "我",
                    subject: subj,
                    subjectTr: "",
                    body,
                    bodyTr: "",
                    at: nowMs,
                    dateLabel: fmtDate(nowMs) + " " + fmtClock(nowMs),
                    unread: false,
                    starred: false,
                    delivered: false,
                    deliverError: "",
                    cardCreated: false,
                    memoryWritten: false,
                    source: "user_sent"
                  };

                  if (m.querySelector("#cp-card").checked && sentMail.conversationId && roche.chat && typeof roche.chat.createCard === "function") {
                    try {
                      const cardPayload = buildCardPayload(sentMail);
                      await roche.chat.createCard({
                        conversationId: sentMail.conversationId,
                        messageType: CARD_TYPE_ID,
                        isMe: true,
                        cardData: cardPayload.cardData,
                        modelText: cardPayload.modelText,
                        timestamp: nowMs
                      });
                      sentMail.cardCreated = true;
                    } catch (_) {}
                  }

                  emails.unshift(sentMail);
                  await saveEmails(roche, emails);
                  const wantReply = m.querySelector("#cp-reply").checked;
                  closeModal();
                  renderList();

                  if (wantReply) {
                    generateAndDeliver({
                      charId,
                      senderNameMode: "char_choice",
                      sendReal: isEmailJsConfigured(settings),
                      includeChatContext: settings.includeChatContext !== false,
                      syncCardToChat: settings.syncCardToChat !== false,
                      replyToEmail: sentMail
                    });
                  } else {
                    roche.ui.toast("邮件已发送给 " + sentMail.charHandle);
                  }
                };
              }
            );
          }

          /* ---- 弹窗：EmailJS 与每日来信设置 ---- */
          function openSettingsModal() {
            const dailyOpts = characters.length
              ? characters.map((c) => '<option value="' + escHtml(c.id) + '"' + ((settings.dailyCharId || characters[0].id) === c.id ? " selected" : "") + ">" + escHtml(c.handle || c.name) + "</option>").join("")
              : '<option value="">暂无角色</option>';

            openModal(
              "⚙ EmailJS 真实发信与每日来信设置",
              '<div class="gm-field"><label>你的真实收件邮箱（To Email）</label><input id="st-to" class="gm-input" type="email" value="' + escHtml(settings.toEmail) + '" placeholder="yourname@qq.com 或 gmail.com"></div>' +
              '<div class="gm-field"><label>EmailJS Service ID</label><input id="st-srv" class="gm-input" value="' + escHtml(settings.serviceId) + '" placeholder="service_xxxxxxx"></div>' +
              '<div class="gm-field"><label>EmailJS Template ID</label><input id="st-tpl" class="gm-input" value="' + escHtml(settings.templateId) + '" placeholder="template_xxxxxxx"></div>' +
              '<div class="gm-field"><label>EmailJS Public Key</label><input id="st-key" class="gm-input" value="' + escHtml(settings.publicKey) + '" placeholder="Account → General 中复制"></div>' +
              '<div class="gm-field"><label>自定义写信文风提示词（可选）</label><textarea id="st-prompt" class="gm-textarea" placeholder="例：保持口语自然，不要酸腐套话…">' + escHtml(settings.customPrompt) + "</textarea></div>" +
              '<label class="gm-check"><input id="st-ctx" type="checkbox"' + (settings.includeChatContext !== false ? " checked" : "") + "><span>写信默认读取最近 50 条私聊上下文</span></label>" +
              '<label class="gm-check"><input id="st-card" type="checkbox"' + (settings.syncCardToChat !== false ? " checked" : "") + "><span>发信后默认在聊天中留存 Gmail 卡片</span></label>" +
              '<div class="gm-guide" style="margin-top:8px;margin-bottom:12px;">' +
              '  <label class="gm-check" style="margin-bottom:8px;"><input id="st-daily-on" type="checkbox"' + (settings.dailyEnabled ? " checked" : "") + "><span><b>📅 每日来信（到点后点开 Gmail 自动发一封）</b></span></label>" +
              '  <div class="gm-field"><label>每日写信角色</label><select id="st-daily-char" class="gm-select">' + dailyOpts + "</select></div>" +
              '  <div class="gm-field" style="margin-bottom:0;"><label>每天几点之后打开自动触发</label><input id="st-daily-time" class="gm-input" type="time" value="' + escHtml(settings.dailyTime || "21:00") + '"></div>' +
              "</div>" +
              '<div style="display:flex;gap:8px;">' +
              '  <button id="st-test" class="gm-btn" type="button" style="flex:1;">🧪 发送测试邮件</button>' +
              '  <button id="st-save" class="gm-btn is-primary" type="button" style="flex:1;">保存配置</button>' +
              "</div>" +
              '<div class="gm-guide">' +
              "  <b>📖 4 步配置 EmailJS（emailjs.com 免费版每月 200 封）：</b><br>" +
              "  1. Email Services → Add New Service 绑定 QQ/163/Gmail，复制 Service ID。<br>" +
              "  2. Email Templates → Create New Template，删掉原文字，填入下面 4 项（From Email 保持默认勾选，Reply To 留空）：" +
              '  <div class="gm-copy-row"><span>To Email：<code>{{to_email}}</code></span><button class="gm-copy-btn" data-copy="{{to_email}}" type="button">复制</button></div>' +
              '  <div class="gm-copy-row"><span>From Name：<code>{{from_name}}</code></span><button class="gm-copy-btn" data-copy="{{from_name}}" type="button">复制</button></div>' +
              '  <div class="gm-copy-row"><span>Subject：<code>{{subject}}</code></span><button class="gm-copy-btn" data-copy="{{subject}}" type="button">复制</button></div>' +
              '  <div class="gm-copy-row"><span>正文 Content：<code>{{{message_html}}}</code></span><button class="gm-copy-btn" data-copy="{{{message_html}}}" type="button">复制</button></div>' +
              "  3. 保存模板后复制 Template ID；在 Account → General 复制 Public Key。<br>" +
              "  4. 填入上方并点「🧪 发送测试邮件」，收到即完成！" +
              "</div>",
              (m) => {
                const collect = () => ({
                  toEmail: m.querySelector("#st-to").value.trim(),
                  serviceId: m.querySelector("#st-srv").value.trim(),
                  templateId: m.querySelector("#st-tpl").value.trim(),
                  publicKey: m.querySelector("#st-key").value.trim(),
                  customPrompt: m.querySelector("#st-prompt").value.trim(),
                  includeChatContext: m.querySelector("#st-ctx").checked,
                  syncCardToChat: m.querySelector("#st-card").checked,
                  dailyEnabled: m.querySelector("#st-daily-on").checked,
                  dailyCharId: m.querySelector("#st-daily-char").value,
                  dailyTime: m.querySelector("#st-daily-time").value || "21:00"
                });

                m.querySelectorAll("[data-copy]").forEach((btn) => {
                  btn.onclick = async () => {
                    const ok = await copyToClipboard(btn.dataset.copy);
                    roche.ui.toast(ok ? "已复制：" + btn.dataset.copy : "请手动复制：" + btn.dataset.copy);
                  };
                });

                m.querySelector("#st-save").onclick = async () => {
                  settings = Object.assign({}, settings, collect());
                  await saveSettings(roche, settings);
                  closeModal();
                  renderList();
                  roche.ui.toast("配置已保存");
                };

                m.querySelector("#st-test").onclick = async () => {
                  const cfg = collect();
                  const btn = m.querySelector("#st-test");
                  btn.disabled = true;
                  btn.textContent = "发送中…";
                  try {
                    await sendViaEmailJs(cfg, {
                      fromName: "Gmail 测试信使",
                      charName: "测试信使",
                      subject: "【测试成功】你的 Roche Gmail 插件已连通",
                      body: "你好！收到这封测试邮件说明你的 EmailJS 配置完全正确。\n\n现在回到 Roche 聊天里让角色给你发封邮件试试吧！",
                      dateLabel: fmtDate(Date.now()) + " " + fmtClock(Date.now())
                    });
                    settings = Object.assign({}, settings, cfg);
                    await saveSettings(roche, settings);
                    roche.ui.toast("✓ 测试邮件发送成功，请查收邮箱");
                  } catch (e) {
                    roche.ui.toast((e && e.message) || "测试发送失败");
                  } finally {
                    btn.disabled = false;
                    btn.textContent = "🧪 发送测试邮件";
                  }
                };
              }
            );
          }

          /* ---- 事件绑定 ---- */
          q("#gm-back").onclick = () => roche.ui.closeApp();
          q("#gm-settings").onclick = openSettingsModal;
          q("#gm-nudge-btn").onclick = openSettingsModal;
          q("#gm-fab-receive").onclick = openRequestModal;
          q("#gm-fab-write").onclick = () => openComposeModal(null);
          q("#gm-search").oninput = (e) => {
            ui.search = e.target.value;
            renderList();
          };
          root.querySelectorAll("#gm-tabs .gm-chip").forEach((btn) => {
            btn.onclick = () => {
              ui.folder = btn.dataset.folder;
              renderList();
            };
          });

          renderList();

          /* ---- 如果是从聊天卡片点进来的，直接定位到该封邮件 ---- */
          try {
            let pendingId = null;
            try { pendingId = await roche.storage.get(STORAGE_KEYS.PENDING_OPEN_MAIL); } catch (_) {}
            if (!pendingId) pendingId = readSharedMirror(STORAGE_KEYS.PENDING_OPEN_MAIL);
            if (pendingId) {
              writeSharedMirror(STORAGE_KEYS.PENDING_OPEN_MAIL, null);
              try { await roche.storage.delete(STORAGE_KEYS.PENDING_OPEN_MAIL); } catch (_) {}
              if (emails.some((m) => m.id === pendingId)) {
                openDetail(pendingId);
              }
            }
          } catch (_) {}

          /* ---- 检查每日来信（到点后点开自动发一封） ---- */
          if (settings.dailyEnabled && characters.length) {
            try {
              const today = fmtDate(Date.now());
              const nowClock = fmtClock(Date.now());
              const lastDate = await roche.storage.get(STORAGE_KEYS.DAILY_LAST_DATE);
              if (lastDate !== today && nowClock >= (settings.dailyTime || "21:00")) {
                await roche.storage.set(STORAGE_KEYS.DAILY_LAST_DATE, today);
              generateAndDeliver({
                charId: settings.dailyCharId || characters[0].id,
                senderNameMode: settings.dailySenderMode || "char_choice",
                sendReal: isEmailJsConfigured(settings),
                includeChatContext: settings.includeChatContext !== false,
                syncCardToChat: settings.syncCardToChat !== false,
                isDaily: true
              });
              }
            } catch (_) {}
          }

          container._rocheGmailCleanup = () => {
            unmounted = true;
          };
        },

        async unmount(container) {
          if (typeof container._rocheGmailCleanup === "function") {
            container._rocheGmailCleanup();
            delete container._rocheGmailCleanup;
          }
          const styleEl = document.getElementById(STYLE_ID);
          if (styleEl) styleEl.remove();
          container.replaceChildren();
        }
      }
    ]
  });
})();