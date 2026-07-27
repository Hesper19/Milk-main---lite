/* ============================================================
 * 摸鱼功能（独立封装为单个文件）
 * ------------------------------------------------------------
 * 设计理念与"随机回复"功能一致：内容从本地数据中随机抽取展示。
 * 本文件分为两部分，用注释隔开：
 *
 *   1)【可编辑区】—— 摸鱼的"地点"和"事件"内容，
 *      可以直接在下面两个数组里添加字符串（保存后刷新页面生效），
 *      也可以在【设置 → 高级功能 → 自定义回复 → 摸鱼】标签页里
 *      直接在界面上添加/删除，两种方式的内容会合并使用。
 *      不需要看懂或改动下面的逻辑代码。
 *
 *   2)【逻辑区】—— 负责随机生成时长/地点/事件、渲染横幅、
 *      绑定按钮事件、按会话持久化展示状态、"到点自动刷新"，
 *      以及"自定义回复"里那个管理界面的渲染，一般不需要改动。
 *
 * 刷新规则：
 *   - 每次抽取都会带一个 1-12 小时的随机"时长"；
 *   - 从抽到那一刻开始计时，时长一到就会自动重新抽一次
 *     （不需要手动刷新页面，也不需要横幅一直开着）；
 *   - 页面关闭再打开时，如果发现上次的时长已经过期，
 *     也会立即重新抽一次；没过期就继续沿用，不会平白重置。
 *   - 点"换一个"按钮可以随时手动立即重新抽取，不受计时影响。
 *
 * 历史记录：
 *   - 每次生成新状态（手动换一个 / 到点自动刷新）都会记一条历史；
 *   - 横幅按钮区会自动插入一个"历史"按钮（不需要改 index.html），
 *     点击后弹出时间轴，按"今天/昨天/前天"分组展示最近 3 天的记录；
 *   - 超过 3 个自然日的记录会在写入时自动清理，不会无限增长。
 *
 * 内容管理说明：
 *   - 下面【可编辑区】数组里的内容视为"内置"内容；
 *   - 在界面里添加的内容会存到浏览器本地（localStorage），
 *     和"内置"内容合并后一起参与随机抽取；
 *   - 在界面里删除一条内容时：如果它是界面里加的，直接删掉；
 *     如果它是【可编辑区】里写的"内置"内容，会记一条"已排除"标记，
 *     之后就不会再被抽到、也不会出现在管理界面里了（不会去改这个文件本身）。
 *
 * 依赖：
 *   - core.js 中的 getStorageKey() 与全局 localforage（用于按会话持久化摸鱼状态，缺失时自动降级为 localStorage）
 *   - index.html 中 id 为 slacking-btn / slacking-banner 等的现成 DOM 结构
 *   - js/core.js 的 LIBRARY_CONFIG 里注册了「摸鱼」这个子标签，
 *     js/features/reply-library.js 在该标签激活时会调用本文件的 renderManagerUI()
 *
 * 对外暴露：window.SlackingFeature = { reroll, toggleBanner, renderManagerUI }
 * ============================================================ */
(function () {
    'use strict';

    /* ================================================================
     *【可编辑区 · 开始】摸鱼地点与事件（内置内容，可选）
     *  每一项用英文引号包裹、逗号隔开，最后一项后面不要加逗号。
     *  "地点" 和 "事件" 各自独立随机抽取、自由组合，数量不需要对应。
     *  下面默认是空数组，可以在这里写，也可以直接在界面里添加，例如：
     *     var SLACKING_LOCATIONS = ["茶水间", "楼梯拐角", "天台"];
     * ================================================================ */
    var SLACKING_LOCATIONS = [
    ];

    var SLACKING_EVENTS = [
    ];
    /* ================================================================
     *【可编辑区 · 结束】下面是逻辑代码，一般不需要改动
     * ================================================================ */

    var STORAGE_KEY = 'slackingState';
    var VISIBLE_KEY = 'slackingBannerVisible';

    // 界面里增删内容用到的本地存储 key
    var USER_LOCATIONS_KEY = 'slackingUserLocations';
    var USER_EVENTS_KEY = 'slackingUserEvents';
    var EXCLUDED_LOCATIONS_KEY = 'slackingExcludedSeedLocations';
    var EXCLUDED_EVENTS_KEY = 'slackingExcludedSeedEvents';

    // 历史记录相关：保存每次抽取（不管是手动换一个还是到点自动刷新）的时间轴
    var HISTORY_KEY = 'slackingHistory';
    var HISTORY_DAYS = 3; // 时间轴只保留"今天/昨天/前天"这最近 3 个自然日

    // 当前状态与自动刷新定时器（模块内部维护，不对外暴露）
    var currentState = null;
    var autoRefreshTimer = null;

    /* ---------------- 本地存储的小工具函数 ---------------- */
    function readJSONArray(key) {
        try {
            var raw = localStorage.getItem(key);
            var arr = raw ? JSON.parse(raw) : [];
            return Array.isArray(arr) ? arr : [];
        } catch (e) { return []; }
    }
    function writeJSONArray(key, arr) {
        try { localStorage.setItem(key, JSON.stringify(arr)); } catch (e) {}
    }

    /* ---------------- 合并"内置内容"与"界面添加内容" ---------------- */
    function getEffectiveLocations() {
        var excluded = readJSONArray(EXCLUDED_LOCATIONS_KEY);
        var seed = (Array.isArray(SLACKING_LOCATIONS) ? SLACKING_LOCATIONS : []).filter(function (x) {
            return excluded.indexOf(x) === -1;
        });
        var user = readJSONArray(USER_LOCATIONS_KEY);
        return seed.concat(user);
    }
    function getEffectiveEvents() {
        var excluded = readJSONArray(EXCLUDED_EVENTS_KEY);
        var seed = (Array.isArray(SLACKING_EVENTS) ? SLACKING_EVENTS : []).filter(function (x) {
            return excluded.indexOf(x) === -1;
        });
        var user = readJSONArray(USER_EVENTS_KEY);
        return seed.concat(user);
    }

    /* ---------------- 界面增删内容用的接口 ---------------- */
    function addLocation(text) {
        text = String(text || '').trim();
        if (!text) return false;
        if (getEffectiveLocations().indexOf(text) !== -1) return false; // 已存在
        var user = readJSONArray(USER_LOCATIONS_KEY);
        user.push(text);
        writeJSONArray(USER_LOCATIONS_KEY, user);
        return true;
    }
    function addEvent(text) {
        text = String(text || '').trim();
        if (!text) return false;
        if (getEffectiveEvents().indexOf(text) !== -1) return false; // 已存在
        var user = readJSONArray(USER_EVENTS_KEY);
        user.push(text);
        writeJSONArray(USER_EVENTS_KEY, user);
        return true;
    }
    function removeLocation(text) {
        var user = readJSONArray(USER_LOCATIONS_KEY);
        var idx = user.indexOf(text);
        if (idx !== -1) {
            user.splice(idx, 1);
            writeJSONArray(USER_LOCATIONS_KEY, user);
            return;
        }
        // 不在"用户添加"列表里，说明是【可编辑区】里的内置内容，记为已排除
        var excluded = readJSONArray(EXCLUDED_LOCATIONS_KEY);
        if (excluded.indexOf(text) === -1) {
            excluded.push(text);
            writeJSONArray(EXCLUDED_LOCATIONS_KEY, excluded);
        }
    }
    function removeEvent(text) {
        var user = readJSONArray(USER_EVENTS_KEY);
        var idx = user.indexOf(text);
        if (idx !== -1) {
            user.splice(idx, 1);
            writeJSONArray(USER_EVENTS_KEY, user);
            return;
        }
        var excluded = readJSONArray(EXCLUDED_EVENTS_KEY);
        if (excluded.indexOf(text) === -1) {
            excluded.push(text);
            writeJSONArray(EXCLUDED_EVENTS_KEY, excluded);
        }
    }

    /* ---------------- 历史记录（时间轴） ---------------- */
    // 只保留"今天"往前数 HISTORY_DAYS 个自然日（含今天）范围内的记录，
    // 比如 HISTORY_DAYS=3 就是保留"今天、昨天、前天"。
    function getHistoryCutoff() {
        var now = new Date();
        var startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
        return startOfToday.getTime() - (HISTORY_DAYS - 1) * 24 * 60 * 60 * 1000;
    }

    function pruneHistory(list) {
        var cutoff = getHistoryCutoff();
        return (Array.isArray(list) ? list : []).filter(function (item) {
            return item && typeof item.generatedAt === 'number' && item.generatedAt >= cutoff;
        });
    }

    function loadHistory() {
        return pruneHistory(readJSONArray(HISTORY_KEY));
    }

    // 每次生成一个新状态（手动"换一个"或到点自动刷新）都记一条历史，
    // 写入时顺便把超出保留天数的旧记录清掉，避免本地存储无限增长。
    function addHistoryEntry(state) {
        if (!state) return;
        var list = readJSONArray(HISTORY_KEY);
        list.push({
            location: state.location,
            event: state.event,
            duration: state.duration,
            generatedAt: state.generatedAt
        });
        writeJSONArray(HISTORY_KEY, pruneHistory(list));
    }

    function getLocations() {
        var list = getEffectiveLocations();
        return list.length ? list : null;
    }

    function getEvents() {
        var list = getEffectiveEvents();
        return list.length ? list : null;
    }

    function pickRandom(arr) {
        return arr[Math.floor(Math.random() * arr.length)];
    }

    // 时长：1-12 小时随机（整数）
    function randomDurationHours() {
        return Math.floor(Math.random() * 12) + 1;
    }

    function generateState() {
        var locations = getLocations();
        var events = getEvents();
        return {
            duration: randomDurationHours(),
            location: locations ? pickRandom(locations) : '（还没有摸鱼地点，去设置里添加吧）',
            event: events ? pickRandom(events) : '（还没有摸鱼事件，去设置里添加吧）',
            generatedAt: Date.now()
        };
    }

    function getExpiresAt(state) {
        return state.generatedAt + state.duration * 60 * 60 * 1000;
    }

    function isExpired(state) {
        if (!state || !state.generatedAt || !state.duration) return true;
        return Date.now() >= getExpiresAt(state);
    }

    function renderState(state) {
        if (!state) return;
        var durationEl = document.getElementById('slacking-duration');
        var locationEl = document.getElementById('slacking-location');
        var eventEl = document.getElementById('slacking-event');
        if (durationEl) durationEl.textContent = state.duration + ' 小时';
        if (locationEl) locationEl.textContent = state.location;
        if (eventEl) eventEl.textContent = state.event;
    }

    // 判断 core.js 里的会话是否已经初始化完成（SESSION_ID 是否已赋值）。
    // 这里只是"提前探路"，不调用 getStorageKey 本身，避免会话未就绪时
    // 触发它内部的 console.error（那个报错本身不影响功能，只是控制台噪音）。
    function isSessionReady() {
        try {
            return typeof SESSION_ID !== 'undefined' && !!SESSION_ID;
        } catch (e) {
            return false;
        }
    }

    // 保存状态：优先复用 core.js 的按会话存储（getStorageKey + localforage），
    // 若会话尚未初始化或 localforage 不可用，则自动降级为 localStorage，保证不报错。
    function saveState(state) {
        try {
            if (isSessionReady() && typeof getStorageKey === 'function' && window.localforage) {
                var key = getStorageKey(STORAGE_KEY);
                localforage.setItem(key, state).catch(function () {});
                return;
            }
        } catch (e) { /* 极端情况下仍可能抛错，走下面的降级方案兜底 */ }
        try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); } catch (e2) {}
    }

    function loadState() {
        return new Promise(function (resolve) {
            try {
                if (isSessionReady() && typeof getStorageKey === 'function' && window.localforage) {
                    var key = getStorageKey(STORAGE_KEY);
                    localforage.getItem(key).then(function (val) {
                        resolve(val || null);
                    }).catch(function () { resolve(null); });
                    return;
                }
            } catch (e) { /* 降级 */ }
            try {
                var raw = localStorage.getItem(STORAGE_KEY);
                resolve(raw ? JSON.parse(raw) : null);
            } catch (e2) { resolve(null); }
        });
    }

    function clearAutoRefreshTimer() {
        if (autoRefreshTimer) {
            clearTimeout(autoRefreshTimer);
            autoRefreshTimer = null;
        }
    }

    // 按当前状态剩余的时长安排下一次自动刷新；时长一到就自动重新抽取
    function scheduleAutoRefresh(state) {
        clearAutoRefreshTimer();
        if (!state) return;
        var remaining = getExpiresAt(state) - Date.now();
        if (remaining < 0) remaining = 0;
        autoRefreshTimer = setTimeout(function () {
            reroll();
        }, remaining);
    }

    // 应用一个新状态：渲染 + 持久化 + 重新安排定时器（不管横幅当前是否可见都会执行，
    // 这样即使横幅是收起状态，计时也在后台继续，下次打开时看到的就是最新的）
    function applyState(state) {
        currentState = state;
        renderState(state);
        scheduleAutoRefresh(state);
    }

    function reroll() {
        var state = generateState();
        saveState(state);
        applyState(state);
        addHistoryEntry(state);
        return state;
    }

    // 页面加载时调用：有未过期的存档就沿用，没有或已过期就立即重新抽一次
    function ensureFreshState() {
        return loadState().then(function (saved) {
            if (saved && !isExpired(saved)) {
                applyState(saved);
            } else {
                reroll();
            }
        });
    }

    function setBannerVisible(visible) {
        var banner = document.getElementById('slacking-banner');
        if (!banner) return;
        banner.style.display = visible ? 'flex' : 'none';
        try { localStorage.setItem(VISIBLE_KEY, visible ? '1' : '0'); } catch (e) {}
    }

    function toggleBanner(forceShow) {
        var banner = document.getElementById('slacking-banner');
        if (!banner) return;
        var shouldShow = (typeof forceShow === 'boolean')
            ? forceShow
            : (banner.style.display === 'none' || !banner.style.display);
        setBannerVisible(shouldShow);
    }

    function bindEvents() {
        var btn = document.getElementById('slacking-btn');
        var rerollBtn = document.getElementById('slacking-reroll-btn');
        var closeBtn = document.getElementById('slacking-close-btn');

        if (btn) btn.addEventListener('click', function () { toggleBanner(); });
        if (rerollBtn) rerollBtn.addEventListener('click', function (e) {
            e.stopPropagation();
            reroll();
        });
        if (closeBtn) closeBtn.addEventListener('click', function (e) {
            e.stopPropagation();
            setBannerVisible(false);
        });
    }

    function init() {
        bindEvents();
        ensureHistoryButton();
        // 状态本身（时长是否过期）与横幅是否显示是两件事：
        // 不管上次有没有打开横幅，都先把状态准备好（过期就重新抽），
        // 再根据上次是否处于打开状态决定要不要显示出来。
        ensureFreshState().then(function () {
            var wasVisible = false;
            try { wasVisible = localStorage.getItem(VISIBLE_KEY) === '1'; } catch (e) {}
            if (wasVisible) setBannerVisible(true);
        });
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }

    /* ================================================================
     * 「自定义回复」弹窗里"摸鱼"标签页的管理界面
     * 由 js/features/reply-library.js 在该标签激活时调用：
     *   window.SlackingFeature.renderManagerUI(container)
     * 样式复用 reply-library.js 已经注入的 .rl-card / .rl-act-btn 等
     * 共享样式，保持和"主字卡"视觉一致。
     * ================================================================ */
    function escHtml(s) {
        return String(s || '')
            .replace(/&/g, '&amp;').replace(/</g, '&lt;')
            .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    }

    function itemListHtml(items, kind) {
        if (!items.length) {
            return '<div style="padding:14px 4px;text-align:center;color:var(--text-secondary);font-size:12.5px;opacity:0.7;">还没有内容，在上面输入后点"添加"</div>';
        }
        return items.map(function (text) {
            return '<div class="rl-card" style="align-items:center;">' +
                        '<div style="flex:1;min-width:0;font-size:13.5px;color:var(--text-primary);word-break:break-all;">' + escHtml(text) + '</div>' +
                        '<div class="rl-card-actions" style="opacity:1;">' +
                            '<button class="rl-act-btn danger slacking-del-btn" data-kind="' + kind + '" data-text="' + escHtml(text) + '" title="删除">' +
                                '<svg width="13" height="13" viewBox="0 0 13 13" fill="none"><line x1="2" y1="3" x2="11" y2="3" stroke="currentColor" stroke-width="1.2" stroke-linecap="round"/><path d="M4.5 3V2.5a.5.5 0 01.5-.5h3a.5.5 0 01.5.5V3"/><path d="M3.5 3.5l.5 7h5l.5-7" stroke="currentColor" stroke-width="1.2" fill="none"/></svg>' +
                            '</button>' +
                        '</div>' +
                    '</div>';
        }).join('');
    }

    function renderManagerUI(container) {
        if (!container) return;
        var locations = getEffectiveLocations();
        var events = getEffectiveEvents();

        container.innerHTML =
            '<div style="padding:14px 15px 30px;">' +
                '<div style="margin-bottom:22px;">' +
                    '<div style="font-size:11px;letter-spacing:1.5px;text-transform:uppercase;color:var(--accent-color);font-weight:700;margin-bottom:10px;">摸鱼地点</div>' +
                    '<div style="display:flex;gap:8px;margin-bottom:10px;">' +
                        '<input type="text" id="slacking-add-location-input" placeholder="例如：茶水间" maxlength="30" style="flex:1;padding:9px 12px;border:1px solid var(--border-color);border-radius:10px;font-size:13px;background:var(--primary-bg);color:var(--text-primary);outline:none;font-family:var(--font-family);">' +
                        '<button id="slacking-add-location-btn" style="padding:9px 16px;background:var(--accent-color);color:#fff;border:none;border-radius:10px;font-size:13px;font-weight:600;cursor:pointer;font-family:var(--font-family);flex-shrink:0;">添加</button>' +
                    '</div>' +
                    '<div id="slacking-location-list">' + itemListHtml(locations, 'location') + '</div>' +
                '</div>' +
                '<div>' +
                    '<div style="font-size:11px;letter-spacing:1.5px;text-transform:uppercase;color:var(--accent-color);font-weight:700;margin-bottom:10px;">摸鱼事件</div>' +
                    '<div style="display:flex;gap:8px;margin-bottom:10px;">' +
                        '<input type="text" id="slacking-add-event-input" placeholder="例如：刷手机摸鱼" maxlength="30" style="flex:1;padding:9px 12px;border:1px solid var(--border-color);border-radius:10px;font-size:13px;background:var(--primary-bg);color:var(--text-primary);outline:none;font-family:var(--font-family);">' +
                        '<button id="slacking-add-event-btn" style="padding:9px 16px;background:var(--accent-color);color:#fff;border:none;border-radius:10px;font-size:13px;font-weight:600;cursor:pointer;font-family:var(--font-family);flex-shrink:0;">添加</button>' +
                    '</div>' +
                    '<div id="slacking-event-list">' + itemListHtml(events, 'event') + '</div>' +
                '</div>' +
            '</div>';

        function bindAddRow(inputId, btnId, addFn) {
            var input = document.getElementById(inputId);
            var btn = document.getElementById(btnId);
            function doAdd() {
                var val = input ? input.value.trim() : '';
                if (!val) return;
                var ok = addFn(val);
                if (ok) {
                    if (input) input.value = '';
                    renderManagerUI(container);
                    if (typeof showNotification === 'function') showNotification('✓ 已添加', 'success', 1500);
                } else if (typeof showNotification === 'function') {
                    showNotification('已经有这一条了', 'warning', 1800);
                }
            }
            if (btn) btn.addEventListener('click', doAdd);
            if (input) input.addEventListener('keydown', function (e) {
                if (e.key === 'Enter') { e.preventDefault(); doAdd(); }
            });
        }
        bindAddRow('slacking-add-location-input', 'slacking-add-location-btn', addLocation);
        bindAddRow('slacking-add-event-input', 'slacking-add-event-btn', addEvent);

        var delBtns = container.querySelectorAll('.slacking-del-btn');
        for (var i = 0; i < delBtns.length; i++) {
            delBtns[i].addEventListener('click', function () {
                var kind = this.dataset.kind;
                var text = this.dataset.text;
                if (kind === 'location') removeLocation(text);
                else removeEvent(text);
                renderManagerUI(container);
            });
        }
    }

    /* ================================================================
     * 摸鱼历史记录（时间轴）
     * ------------------------------------------------------------
     * 不需要改动 index.html：这里在横幅的按钮区（.slacking-actions）
     * 动态插入一个"历史"按钮，点击后动态创建一个居中弹窗，
     * 按"今天 / 昨天 / 前天"分组展示最近 3 天抽到过的摸鱼状态。
     * 弹窗用完即从 DOM 里移除，不常驻。
     * ================================================================ */
    function formatClockTime(ts) {
        var d = new Date(ts);
        var hh = String(d.getHours()).padStart(2, '0');
        var mm = String(d.getMinutes()).padStart(2, '0');
        return hh + ':' + mm;
    }

    // 返回"今天"/"昨天"/"前天"/"X月X日"这样的自然日标签
    function dayLabel(ts) {
        var d = new Date(ts);
        var now = new Date();
        var d0 = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
        var n0 = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
        var diffDays = Math.round((n0 - d0) / (24 * 60 * 60 * 1000));
        if (diffDays === 0) return '今天';
        if (diffDays === 1) return '昨天';
        if (diffDays === 2) return '前天';
        return (d.getMonth() + 1) + '月' + d.getDate() + '日';
    }

    function closeHistoryModal() {
        var overlay = document.getElementById('slacking-history-modal');
        if (overlay && overlay.parentNode) overlay.parentNode.removeChild(overlay);
    }

    function renderHistoryTimeline(bodyEl) {
        var list = loadHistory();
        list.sort(function (a, b) { return b.generatedAt - a.generatedAt; }); // 新的排前面

        if (!list.length) {
            bodyEl.innerHTML = '<div style="padding:34px 10px;text-align:center;color:var(--text-secondary);font-size:12.5px;opacity:0.7;">最近 ' + HISTORY_DAYS + ' 天还没有摸鱼记录</div>';
            return;
        }

        var groups = [];
        var lastLabel = null;
        list.forEach(function (item) {
            var label = dayLabel(item.generatedAt);
            if (label !== lastLabel) {
                groups.push({ label: label, items: [] });
                lastLabel = label;
            }
            groups[groups.length - 1].items.push(item);
        });

        var html = '';
        groups.forEach(function (g) {
            html += '<div style="font-size:11px;letter-spacing:1.5px;text-transform:uppercase;color:var(--accent-color);font-weight:700;margin:16px 0 8px;">' + escHtml(g.label) + '</div>';
            html += '<div style="position:relative;padding-left:14px;border-left:2px solid var(--border-color);">';
            g.items.forEach(function (item) {
                html +=
                    '<div style="position:relative;padding-bottom:14px;">' +
                        '<div style="position:absolute;left:-19px;top:3px;width:8px;height:8px;border-radius:50%;background:var(--accent-color);"></div>' +
                        '<div style="font-size:11.5px;color:var(--text-secondary);margin-bottom:2px;">' + formatClockTime(item.generatedAt) + ' · 摸鱼 ' + item.duration + ' 小时</div>' +
                        '<div style="font-size:13.5px;color:var(--text-primary);">' + escHtml(item.location) + ' · ' + escHtml(item.event) + '</div>' +
                    '</div>';
            });
            html += '</div>';
        });
        bodyEl.innerHTML = html;
    }

    function openHistoryModal() {
        closeHistoryModal(); // 防止重复打开

        var overlay = document.createElement('div');
        overlay.id = 'slacking-history-modal';
        overlay.style.cssText = 'position:fixed;inset:0;z-index:9999;display:flex;align-items:center;justify-content:center;background:rgba(0,0,0,0.5);backdrop-filter:blur(8px);-webkit-backdrop-filter:blur(8px);';

        var card = document.createElement('div');
        card.style.cssText = 'background:var(--primary-bg);border-radius:20px;padding:20px 18px 16px;width:min(360px,90vw);max-height:75vh;display:flex;flex-direction:column;box-shadow:0 20px 60px rgba(0,0,0,0.28);border:1px solid var(--border-color);font-family:var(--font-family);';

        var header = document.createElement('div');
        header.style.cssText = 'display:flex;align-items:center;justify-content:space-between;margin-bottom:6px;flex-shrink:0;';
        header.innerHTML =
            '<span style="font-size:15px;font-weight:700;color:var(--text-primary);"><i class="fas fa-history" style="margin-right:6px;color:var(--accent-color);"></i>摸鱼历史</span>' +
            '<button id="slacking-history-close-btn" style="background:none;border:none;font-size:18px;color:var(--text-secondary);cursor:pointer;padding:2px 6px;border-radius:6px;line-height:1;">&times;</button>';

        var body = document.createElement('div');
        body.id = 'slacking-history-body';
        body.style.cssText = 'overflow-y:auto;flex:1;min-height:0;margin-top:6px;';

        card.appendChild(header);
        card.appendChild(body);
        overlay.appendChild(card);
        document.body.appendChild(overlay);

        renderHistoryTimeline(body);

        overlay.addEventListener('click', function (e) {
            if (e.target === overlay) closeHistoryModal();
        });
        var closeBtn = document.getElementById('slacking-history-close-btn');
        if (closeBtn) closeBtn.addEventListener('click', closeHistoryModal);
    }

    // 往横幅的按钮区里插入一个"历史"按钮（只插入一次），
    // 不需要改动 index.html，样式复用 .slacking-action-btn 现成的类。
    function ensureHistoryButton() {
        if (document.getElementById('slacking-history-btn')) return;
        var actions = document.querySelector('#slacking-banner .slacking-actions');
        if (!actions) return;
        var btn = document.createElement('button');
        btn.id = 'slacking-history-btn';
        btn.className = 'slacking-action-btn';
        btn.title = '摸鱼历史';
        btn.innerHTML = '<i class="fas fa-history"></i>';
        actions.insertBefore(btn, actions.firstChild);
        btn.addEventListener('click', function (e) {
            e.stopPropagation();
            openHistoryModal();
        });
    }

    window.SlackingFeature = {
        reroll: reroll,
        toggleBanner: toggleBanner,
        renderManagerUI: renderManagerUI,
        openHistoryModal: openHistoryModal
    };
})();
