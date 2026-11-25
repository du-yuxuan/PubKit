// 自动存草稿（saveDraft）的单元回归。
//
// 覆盖两层，刻意不碰浏览器（那是 verify21 的活）：
//
//   ① SW 侧 normalizeImportOpts 的透传 —— 见 t_sw_import.js 的「saveDraft」段
//      （它要 tabs/storage 桩，跟 handleImport 放一起更省）。
//   ② **content 侧的按钮选择规则** —— 本文件。这是整条链上唯一「点错了会有
//      不可撤销后果」的环节：真机底部操作条上「保存并群发」「预览并发表」
//      与「保存为草稿」并排着，选错就是一次群发。规则必须是纯函数、必须被
//      逐条钉死，不能只靠 E2E 跑一遍看看。
//
// 测的三个纯函数 + 一个去重集合，全部从真实的 plugin/content/content.js 里
// 抽出来 eval（不抄一份实现），所以改实现就会让这里的断言红。
const fs = require('fs');
const { JSDOM } = require('jsdom');
const H = require('./harness.js');
const { extractFrom } = require('./extract.js');

const SRC = fs.readFileSync(__dirname + '/../plugin/content/content.js', 'utf8');

// 顶层常量（函数外的 const）抽不出来，按声明抓。
// 数组与标量两种形态都要抓：标签表是数组，配额/时限是数字。
function grabConst(name) {
  const m = new RegExp('const ' + name + ' = (?:\\[[^\\]]*\\]|[^;]+);').exec(SRC);
  if (!m) throw new Error('not found: ' + name);
  return m[0];
}
function grabSetDecl(name) {
  const m = new RegExp('const ' + name + ' = new Set\\(\\);').exec(SRC);
  if (!m) throw new Error('not found: ' + name);
  return m[0];
}

const EVAL_SRC = [
  grabConst('SAVE_DRAFT_LABELS'),
  grabConst('SAVE_DRAFT_FORBIDDEN'),
  grabConst('SAVE_DRAFT_SCOPES'),
  grabConst('SAVE_DRAFT_CLAIM_KEEP'),
  grabSetDecl('saveDraftClaimed'),
  // _isVisible 是顶格声明的（Editor detection 那一节），findSaveDraftControl
  // 在 UI 那一段里、带两格缩进——两种都要按各自的缩进规则抽。
  extractFrom(SRC, '_isVisible'),
  extractFrom(SRC, 'ownVisibleText', { indent: true }),
  extractFrom(SRC, 'isSaveDraftControl', { indent: true }),
  extractFrom(SRC, 'findSaveDraftControl', { indent: true }),
  extractFrom(SRC, 'claimSaveDraft', { indent: true }),
  extractFrom(SRC, 'releaseSaveDraftClaim', { indent: true })
].join('\n\n');

function mk() {
  const dom = new JSDOM('<!DOCTYPE html><html><body></body></html>', {
    runScripts: 'outside-only', url: 'https://mp.weixin.qq.com/cgi-bin/appmsg?t=media/appmsg_edit_v2'
  });
  const w = dom.window;
  const api = w.eval(['(function () {', EVAL_SRC,
    'return { ownVisibleText: ownVisibleText, isSaveDraftControl: isSaveDraftControl,',
    '         findSaveDraftControl: findSaveDraftControl,',
    '         claimSaveDraft: claimSaveDraft, releaseSaveDraftClaim: releaseSaveDraftClaim,',
    '         SAVE_DRAFT_LABELS: SAVE_DRAFT_LABELS,',
    '         SAVE_DRAFT_FORBIDDEN: SAVE_DRAFT_FORBIDDEN,',
    '         SAVE_DRAFT_CLAIM_KEEP: SAVE_DRAFT_CLAIM_KEEP };',
    '})()'].join('\n'));
  return { w: w, api: api };
}

// 造一个按钮。html 为空时用纯文案。
function el(w, html, text) {
  const b = w.document.createElement('button');
  b.setAttribute('type', 'button');
  if (html != null) b.innerHTML = html;
  else b.textContent = text;
  w.document.body.appendChild(b);
  return b;
}

(async () => {
  const { w, api } = mk();

  // ── 1. 文案提取：图标与嵌套 span 不能污染「精确等于」比对 ──
  {
    const t1 = api.ownVisibleText(el(w, null, '保存为草稿'));
    H.check('文案: 纯文本按钮', t1, '保存为草稿');

    const t2 = api.ownVisibleText(el(w, '<svg></svg>保存为草稿', null));
    H.check('文案: 带 inline SVG 图标的按钮', t2, '保存为草稿');

    const t3 = api.ownVisibleText(el(w, '<span>保存为草稿</span>', null));
    H.check('文案: 文案在嵌套 span 里', t3, '保存为草稿');

    const t4 = api.ownVisibleText(el(w, '<svg></svg><span class=lbl> 保存为草稿\n</span>', null));
    H.check('文案: 图标 + span + 换行缩进', t4, '保存为草稿');

    const t5 = api.ownVisibleText(el(w, '<span>保存</span><a href=#>去看文章</a>', null));
    H.check('文案: 不吞嵌套交互元素（a 里的字不算按钮文案）', t5, '保存');

    const t6 = api.ownVisibleText(el(w, '<svg></svg>', null));
    H.check('文案: 只有图标时为空串', t6, '');

    const t7 = api.ownVisibleText(el(w, null, '　保存　为草稿　'));
    H.check('文案: 全角空格也归一掉', t7, '保存为草稿');
  }

  // ── 2. 白名单：这三个文案必须被认出来 ──
  {
    H.checkTrue('白名单: 「保存为草稿」', api.isSaveDraftControl(el(w, null, '保存为草稿')));
    H.checkTrue('白名单: 「存草稿」', api.isSaveDraftControl(el(w, null, '存草稿')));
    H.checkTrue('白名单: 「保存」', api.isSaveDraftControl(el(w, null, '保存')));
    H.checkTrue('白名单: 文案带首尾空白', api.isSaveDraftControl(el(w, null, '  保存为草稿  ')));
    H.checkTrue('白名单: 文案在 span 里', api.isSaveDraftControl(el(w, '<span>保存为草稿</span>', null)));
    const a = w.document.createElement('a');
    a.textContent = '保存';
    w.document.body.appendChild(a);
    H.checkTrue('白名单: <a> 也算交互元素', api.isSaveDraftControl(a));
    const div = w.document.createElement('div');
    div.setAttribute('role', 'button');
    div.textContent = '保存为草稿';
    w.document.body.appendChild(div);
    H.checkTrue('白名单: [role=button] 也算交互元素', api.isSaveDraftControl(div));
  }

  // ── 3. 黑名单：一个都不能点 ──
  //
  // 这一节是整份测试的重点。「保存并群发」「预览并发表」在真实后台里与
  // 「保存为草稿」并排着，文案都含「保存」或「发表」——用「包含保存」去匹配
  // 就会点成一次群发，不可撤销。
  {
    H.check('黑名单: 「保存并群发」', api.isSaveDraftControl(el(w, null, '保存并群发')), false);
    H.check('黑名单: 「保存并发表」', api.isSaveDraftControl(el(w, null, '保存并发表')), false);
    H.check('黑名单: 「保存并提交」', api.isSaveDraftControl(el(w, null, '保存并提交')), false);
    H.check('黑名单: 「预览并发表」', api.isSaveDraftControl(el(w, null, '预览并发表')), false);
    H.check('黑名单: 「发表」', api.isSaveDraftControl(el(w, null, '发表')), false);
    H.check('黑名单: 「群发」', api.isSaveDraftControl(el(w, null, '群发')), false);
    H.check('黑名单: 「预览」', api.isSaveDraftControl(el(w, null, '预览')), false);
    H.check('黑名单: 「发布」', api.isSaveDraftControl(el(w, null, '发布')), false);
    H.check('黑名单: 「存草稿并群发」', api.isSaveDraftControl(el(w, null, '存草稿并群发')), false);
    H.check('黑名单: 「保存为草稿并发送」', api.isSaveDraftControl(el(w, null, '保存为草稿并发送')), false);
    // 前缀/后缀变体同样不认：白名单是**精确等于**，不是包含。
    H.check('黑名单: 「保存为草稿吗」', api.isSaveDraftControl(el(w, null, '保存为草稿吗')), false);
    H.check('黑名单: 「点击保存为草稿」', api.isSaveDraftControl(el(w, null, '点击保存为草稿')), false);
    H.check('黑名单: 「已保存」', api.isSaveDraftControl(el(w, null, '已保存')), false);
    // 非交互元素：页面上一段写着「保存为草稿」的说明文字不是按钮。
    const p = w.document.createElement('p');
    p.textContent = '保存为草稿';
    w.document.body.appendChild(p);
    H.check('黑名单: 普通 <p> 不算按钮', api.isSaveDraftControl(p), false);
    // 空文案。
    H.check('黑名单: 只有图标的按钮', api.isSaveDraftControl(el(w, '<svg></svg>', null)), false);
  }

  // ── 4. 分层查找：先底部操作区，再全文兜底；跳过隐藏与置灰 ──
  {
    w.document.body.innerHTML = '';
    // 4-a. 有 .page_action 容器时，点容器里那个（哪怕页面别处也有一个「保存」）。
    const scope = w.document.createElement('div');
    scope.className = 'page_action';
    scope.innerHTML = '<button type=button>预览</button>'
      + '<button type=button id=in-scope>保存为草稿</button>'
      + '<button type=button>发表</button>';
    w.document.body.appendChild(scope);
    const stray = w.document.createElement('button');
    stray.textContent = '保存';
    w.document.body.appendChild(stray);
    const got = api.findSaveDraftControl();
    H.checkTrue('分层: 优先点底部操作区里的「保存为草稿」',
      !!(got && got.el && got.el.id === 'in-scope'));
    H.checkTrue('分层: 回报里带命中层级（scope:…）',
      !!(got && /^scope:/.test(got.how)));
    H.check('分层: 回报里带按钮文案', got && got.label, '保存为草稿');
    // 清场：4-b 要验「容器失效时退回全文」，留着这个容器就永远走第一层。
    scope.remove();
    stray.remove();
  }
  {
    w.document.body.innerHTML = '';
    // 4-b. 没有容器时退回全文，但只认精确文案。
    const stray = w.document.createElement('button');
    stray.textContent = '保存';
    w.document.body.appendChild(stray);
    const got = api.findSaveDraftControl();
    H.checkTrue('分层: 容器失效时仍能在全文找到「保存」', !!got);
    H.check('分层: 全文兜底的层级标记是 document', got && got.how, 'document');
    H.check('分层: 全文兜底拿到的就是那个「保存」', got && got.label, '保存');
    stray.remove();
  }
  {
    w.document.body.innerHTML = '';
    // 4-c. 置灰的按钮不点（点了什么都不会发生，回执会说谎）。
    const off = w.document.createElement('button');
    off.textContent = '保存为草稿';
    off.disabled = true;
    w.document.body.appendChild(off);
    const got = api.findSaveDraftControl();
    H.check('分层: 只有置灰按钮时找不到可点的',
      got === null, true);
    H.check('分层: 置灰的按钮仍然过得了文案关（排除它的不是文案规则）',
      api.isSaveDraftControl(off), true);
    off.remove();
  }
  {
    w.document.body.innerHTML = '';
    // 4-d. 隐藏的副本不点（display:none 的模板实例）。
    const hidden = w.document.createElement('div');
    hidden.className = 'page_action';
    hidden.style.display = 'none';
    hidden.innerHTML = '<button type=button id=hidden-save>保存为草稿</button>';
    w.document.body.appendChild(hidden);
    const got = api.findSaveDraftControl();
    H.checkTrue('分层: 隐藏容器里的按钮不会被选中',
      !!(got === null || got.el.id !== 'hidden-save'));
    hidden.remove();
  }

  // ── 5. 一个槽只点一次 ──
  {
    H.checkTrue('去重: 同一个槽第一次放行', api.claimSaveDraft('mp_injector_pending:7'));
    H.check('去重: 同一个槽第二次拦住', api.claimSaveDraft('mp_injector_pending:7'), false);
    H.checkTrue('去重: 不同的槽互不影响', api.claimSaveDraft('mp_injector_pending:8'));
    H.check('去重: 第三个槽也放行', api.claimSaveDraft('mp_injector_pending:9'), true);
    // 没点成要把名额还回去，否则恢复路径重试时再也点不了。
    api.releaseSaveDraftClaim('mp_injector_pending:7');
    H.checkTrue('去重: 释放后可以再认领', api.claimSaveDraft('mp_injector_pending:7'));
    H.check('去重: 释放只影响那一个槽', api.claimSaveDraft('mp_injector_pending:8'), false);
    // 集合有上限：超出的最早那条被挤掉，不会无限攒。
    const keep = api.SAVE_DRAFT_CLAIM_KEEP;
    for (let i = 0; i < keep + 5; i++) api.claimSaveDraft('flood:' + i);
    H.check('去重: 超出上限后最早的槽被挤出（可再次认领）',
      api.claimSaveDraft('flood:0'), true);
    H.check('去重: 还没被挤掉的槽仍然拦着',
      api.claimSaveDraft('flood:' + (keep + 4)), false);
  }

  H.summary();
})().catch(e => { console.error('FATAL', e); process.exit(2); });
