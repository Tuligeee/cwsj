/* =========================================================
   view-workbench.js — 工作台（任务平台里的工具入口页）
   =========================================================
   2026-11-16：任务平台搬到根路径后，这一页就是「一个入口点所有工具」。
   2026-12-30：工具按用途分类，分类顺序和名称看 WB_CATEGORIES。
     加工具：在 WB_TOOLS 里加一项，cat 填所属分类的 id。
     加分类：在 WB_CATEGORIES 里加 { id, name }，再把工具挂过去。
     空分类不显示；cat 没匹配到或漏填的工具收进末尾「其他工具」，不会丢入口。
   ========================================================= */

/* 同一台服务器上其它服务的地址：
   Api.base 就是任务平台自己挂载的前缀（IP 下 ''、域名下 '/cwsj'），
   兄弟服务就在它下面一级，直接拼即可。
     IP    ：''      + /tool/ledger/ → /tool/ledger/
     域名  ：'/cwsj' + /tool/ledger/ → /cwsj/tool/ledger/
   2026-11-16 之前这里会「去掉最后一段」，那是任务平台还挂在 /cwsj/cwsj 时的算法；
   搬到根路径后必须直接用 Api.base，否则域名下会算成 /tool/... 跑到对方主站去。 */
function wbSibling(name) {
  const base = ((typeof window !== 'undefined' && window.Api && window.Api.base) || '').replace(/\/$/, '');
  return base + '/' + name + '/';
}

/* 工作台分类：顺序就是页面上的分类顺序。
   门店运营：门店日常要用的作业工具。
   经营数据：看数、查账、分析用的看板与报表。 */
const WB_CATEGORIES = [
  { id: 'store-ops', name: '门店运营' },
  { id: 'business-data', name: '经营数据' }
];

/* 工作台里的工具清单
   icon 取值见 ui.js 的 ICON_PATHS；url | onclick 二选一，都没有的显示为停用占位。
   码表核对（meter）现在还在老路径；等第二批搬进 /tool/ 时，
   把 wbSibling('meter') 改成 wbSibling('tool/meter') 即可。 */
const WB_TOOLS = [
  {
    cat: 'store-ops',
    icon: 'inbox',
    name: '物品流转',
    desc: '入库 · 转仓 · 盘点 · 礼品机记录',
    url: wbSibling('instock')
  },
  {
    cat: 'store-ops',
    icon: 'checklist',
    name: '码表核对',
    desc: '机台码表填报与对账',
    url: wbSibling('meter')
  },
  {
    cat: 'business-data',
    icon: 'chart',
    name: '账本看板',
    desc: '投放花费 · 渠道成交 · ROI',
    url: wbSibling('tool/ledger')
  }
];

/* 按 WB_CATEGORIES 的顺序把工具归组，只返回有工具的分类。
   不修改入参，方便单测和以后在别处复用同一份配置。 */
function groupWorkbenchTools(tools, categories) {
  const groups = [];
  const byId = {};
  (categories || WB_CATEGORIES).forEach(c => {
    if (!c || !c.id || byId[c.id]) return;
    const g = { id: c.id, name: c.name || c.id, tools: [] };
    byId[c.id] = g;
    groups.push(g);
  });

  let other = null;
  (tools || []).forEach(t => {
    if (!t) return;
    let g = byId[t.cat];
    if (!g) {
      if (!other) {
        other = { id: 'other', name: '其他工具', tools: [] };
        groups.push(other);
      }
      g = other;
    }
    g.tools.push(t);
  });
  return groups.filter(g => g.tools.length);
}

function pageWorkbench() {
  const wrap = h('div', { class: 'wb-page' });
  const groups = groupWorkbenchTools(WB_TOOLS, WB_CATEGORIES);

  /* 一个工具都没有 → 占位说明，不假装有内容 */
  if (!groups.length) {
    wrap.appendChild(h('div', { class: 'wb-empty' }, [
      h('div', { class: 'wb-empty-ico', html: iconSvg('grid', 24) }),
      h('div', { class: 'wb-empty-t', text: '工具还没放进来' }),
      h('div', { class: 'wb-empty-d', text: '这一页留给常用工具，加进来后会按分类排列。' })
    ]));
    return wrap;
  }

  groups.forEach(c => {
    const titleId = 'wb-cat-' + c.id;
    const head = h('h2', { class: 'wb-cat-t', id: titleId, text: c.name });
    const grid = h('div', { class: 'wb-grid' });

    c.tools.forEach(t => {
      const usable = !!(t.url || t.onclick);
      const parts = [
        h('span', { class: 'wb-ico', 'aria-hidden': 'true', html: iconSvg(t.icon || 'dot', 20) }),
        h('span', { class: 'wb-body' }, [
          h('span', { class: 'wb-n', text: t.name || '' }),
          h('span', { class: 'wb-d', text: t.desc || '' })
        ]),
        usable ? h('span', { class: 'wb-go', 'aria-hidden': 'true', text: '\u203a' }) : null
      ];

      /* 真实链接 / 按钮：键盘可聚焦、可回车打开、可右键新标签页 */
      let card;
      if (t.url) card = h('a', { class: 'wb-card', href: t.url }, parts);
      else if (t.onclick) card = h('button', { class: 'wb-card', type: 'button', onclick: t.onclick }, parts);
      else card = h('button', { class: 'wb-card off', type: 'button', disabled: 'disabled' }, parts);
      grid.appendChild(card);
    });

    wrap.appendChild(h('section', {
      class: 'wb-cat',
      dataset: { cat: c.id },
      'aria-labelledby': titleId
    }, [head, grid]));
  });
  return wrap;
}

/* 供 Node 单测读取同一份配置与归组逻辑；浏览器里 module 不存在，不受影响。 */
if (typeof module !== 'undefined' && module.exports) {
  module.exports = { WB_CATEGORIES, WB_TOOLS, wbSibling, groupWorkbenchTools };
}
