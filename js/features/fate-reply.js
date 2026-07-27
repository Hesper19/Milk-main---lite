/* ============================================================
 * 系统随机占卜回复功能（独立封装）
 * ------------------------------------------------------------
 * 功能：对方每次"回复"时，有 1% 的概率不发送普通回复，
 * 而是随机抽取【1 张雷诺曼卡】或【3 张塔罗牌】作为回复内容发送。
 *
 * 牌库数据直接复用 js/games.js 里已有的正式牌库，不再另起一套：
 *   - 雷诺曼：LENORMAND_CARDS_40 / getLenormandCards()（会自动遵循用户在
 *     占卜功能里选择的 36 张或 40 张体系）
 *   - 塔罗：ALL_78_TAROT_CARDS（78 张全牌，含正逆位含义）
 * 因此本文件必须在 js/games.js 之后加载；index.html 中已经把
 * <script src="js/features/fate-reply.js"> 放在了 <script src="js/games.js"> 之后。
 * 即便加载顺序被意外调整，下面的代码也做了存在性判断，取不到牌库时
 * 会直接跳过本次占卜回复，不会导致报错或影响正常回复流程。
 *
 * 使用方式：core.js 的 simulateReply() 中会在合适位置调用
 *   window.FateReplyFeature.maybeGenerate()
 * 命中概率时返回格式化好的文本，未命中返回 null，
 * 实际发送、渲染、保存仍由 core.js 现有的 addMessage 流程完成，
 * 这样两个文件之间只有一个很窄的接口，方便独立维护。
 * ============================================================ */
(function () {
    'use strict';

    // 触发概率：1%
    var TRIGGER_PROBABILITY = 0.02;

    // 过去/现在/未来三个位置的标签，沿用 games.js 里"每日运势三牌阵"的同一套标签，保持文案风格统一
    var TAROT_POSITION_LABELS = ['过去 · 根源', '现在 · 核心', '未来 · 启示'];

    function pickRandom(arr) {
        return arr[Math.floor(Math.random() * arr.length)];
    }

    // 从数组中不放回地随机抽取 count 张（与 games.js 里 shuffle 再 slice 的写法保持一致）
    function drawCards(deck, count) {
        var shuffled = deck.slice().sort(function () { return Math.random() - 0.5; });
        return shuffled.slice(0, count);
    }

    // 塔罗的正逆位含义原文是用"、"分隔的一长串关键词，聊天回复里只取前两个词，
    // 读起来更像一句自然的话，完整含义仍可在原有的塔罗占卜功能里查看。
    function shortMeaning(fullMeaning) {
        if (!fullMeaning) return '';
        var parts = String(fullMeaning).split('、').filter(Boolean);
        return parts.slice(0, 2).join('、');
    }

    // 取雷诺曼当前可用的牌库：优先复用 games.js 里的 getLenormandCards()
    // （会自动遵循用户选择的 36/40 张体系），取不到时退回完整的 40 张表。
    function getLenormandDeck() {
        try {
            if (typeof getLenormandCards === 'function') {
                var cards = getLenormandCards();
                if (Array.isArray(cards) && cards.length) return cards;
            }
        } catch (e) {}
        try {
            if (typeof LENORMAND_CARDS_40 !== 'undefined' && LENORMAND_CARDS_40.length) return LENORMAND_CARDS_40;
        } catch (e) {}
        return null;
    }

    // 取塔罗牌库：直接复用 games.js 里的 ALL_78_TAROT_CARDS
    function getTarotDeck() {
        try {
            if (typeof ALL_78_TAROT_CARDS !== 'undefined' && ALL_78_TAROT_CARDS.length) return ALL_78_TAROT_CARDS;
        } catch (e) {}
        return null;
    }

    // 抽 1 张雷诺曼卡，返回 { text, cardsForHistory }
    function drawLenormand() {
        var deck = getLenormandDeck();
        if (!deck) return null;
        var card = pickRandom(deck);
        var icon = card.icon ? (card.icon + ' ') : '';
        var text = '【雷诺曼占卜】\n' + icon + '为你抽到了「' + card.name + '」\n「' + card.keyword + '」—— ' + card.meaning;
        return {
            text: text,
            historyType: '雷诺曼单张（自动回复）',
            cardsForHistory: [{ name: card.name, keyword: card.keyword, position: '', isReversed: false, meaning: card.meaning }]
        };
    }

    // 抽 3 张塔罗牌（过去/现在/未来牌阵），每张随机正位/逆位，返回 { text, cardsForHistory }
    function drawTarotThree() {
        var deck = getTarotDeck();
        if (!deck) return null;
        var drawn = drawCards(deck, 3);
        var cardsForHistory = [];
        var lines = drawn.map(function (card, i) {
            var isReversed = Math.random() > 0.5;
            var fullMeaning = isReversed ? card.reversed : card.upright;
            var meaning = shortMeaning(fullMeaning);
            var posLabel = TAROT_POSITION_LABELS[i];
            cardsForHistory.push({ name: card.name, keyword: card.keyword, position: posLabel, isReversed: isReversed, meaning: fullMeaning });
            return posLabel + '：' + card.name + '（' + (isReversed ? '逆位' : '正位') + '）「' + card.keyword + '」—— ' + meaning;
        });
        var text = '【塔罗三牌阵】\n' + lines.join('\n');
        return { text: text, historyType: '塔罗三张（自动回复）', cardsForHistory: cardsForHistory };
    }

    // 命中 1% 概率时，随机选择"雷诺曼单抽"或"塔罗三牌阵"之一；
    // 若命中但对应牌库暂时取不到（例如 games.js 尚未加载），则视为未命中，返回 null。
    // 同时会把这次自动抽取写入现有的占卜历史记录（若该功能存在），方便和手动占卜一起回顾。
    function maybeGenerate() {
        if (Math.random() >= TRIGGER_PROBABILITY) return null;

        var result = (Math.random() < 0.5) ? drawLenormand() : drawTarotThree();
        if (!result) return null;

        try {
            if (typeof saveDiviHistory === 'function') {
                saveDiviHistory({ type: result.historyType, question: '', cards: result.cardsForHistory });
            }
        } catch (e) { /* 历史记录写入失败不应影响回复本身 */ }

        return result.text;
    }

    window.FateReplyFeature = {
        TRIGGER_PROBABILITY: TRIGGER_PROBABILITY,
        drawLenormand: drawLenormand,
        drawTarotThree: drawTarotThree,
        maybeGenerate: maybeGenerate
    };
})();
