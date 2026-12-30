/* 工作台分类与配置单测：不依赖数据库和浏览器，node tests/workbench.test.js */
const assert = require('assert');
const { WB_CATEGORIES, WB_TOOLS, wbSibling, groupWorkbenchTools } = require('../web/js/view-workbench.js');
let passed = 0;
function check(name, fn) { fn(); passed++; console.log('  ok ' + name); }

console.log('workbench');

check('现有三个工具分为两组，组内、组间顺序由配置决定', () => {
  const groups = groupWorkbenchTools(WB_TOOLS, WB_CATEGORIES);
  assert.deepStrictEqual(groups.map(g => g.name), ['门店运营', '经营数据']);
  assert.deepStrictEqual(groups[0].tools.map(t => t.name), ['物品流转', '码表核对']);
  assert.deepStrictEqual(groups[1].tools.map(t => t.name), ['账本看板']);
  assert.deepStrictEqual(groups.map(g => g.tools.length), [2, 1]);
});

check('三个入口地址保持不变', () => {
  const byName = Object.fromEntries(WB_TOOLS.map(t => [t.name, t.url]));
  assert.strictEqual(byName['物品流转'], '/instock/');
  assert.strictEqual(byName['码表核对'], '/meter/');
  assert.strictEqual(byName['账本看板'], '/tool/ledger/');
  global.window = { Api: { base: '/cwsj/cwsj-stg' } };
  try {
    assert.strictEqual(wbSibling('instock'), '/cwsj/cwsj-stg/instock/');
    assert.strictEqual(wbSibling('meter'), '/cwsj/cwsj-stg/meter/');
    assert.strictEqual(wbSibling('tool/ledger'), '/cwsj/cwsj-stg/tool/ledger/');
  } finally { delete global.window; }
});

check('空分类不显示，工具即使写在分类前也不影响分类顺序', () => {
  const cats = [{ id: 'a', name: '甲' }, { id: 'empty', name: '空' }, { id: 'b', name: '乙' }];
  const tools = [{ cat: 'b', name: 'B1' }, null, { cat: 'a', name: 'A1' }, { cat: 'b', name: 'B2' }];
  const groups = groupWorkbenchTools(tools, cats);
  assert.deepStrictEqual(groups.map(g => g.name), ['甲', '乙']);
  assert.deepStrictEqual(groups[1].tools.map(t => t.name), ['B1', 'B2']);
});

check('漏填或写错 cat 的工具落入末尾其他工具，不丢入口', () => {
  const cats = [{ id: 'a', name: '甲' }];
  const tools = [{ cat: 'typo', name: '错类' }, { cat: 'a', name: 'A1' }, { name: '漏类' }];
  const groups = groupWorkbenchTools(tools, cats);
  assert.deepStrictEqual(groups.map(g => g.name), ['甲', '其他工具']);
  assert.deepStrictEqual(groups[1].tools.map(t => t.name), ['错类', '漏类']);
});

check('没有工具时返回空数组，页面上走空状态', () => {
  assert.deepStrictEqual(groupWorkbenchTools([], WB_CATEGORIES), []);
  assert.deepStrictEqual(groupWorkbenchTools(null, WB_CATEGORIES), []);
  assert.deepStrictEqual(groupWorkbenchTools([null, undefined], WB_CATEGORIES), []);
});

check('归组不修改传入的配置与工具', () => {
  const cats = WB_CATEGORIES.map(c => ({ ...c }));
  const tools = WB_TOOLS.map(t => ({ ...t }));
  const before = JSON.stringify({ cats, tools });
  groupWorkbenchTools(tools, cats);
  assert.strictEqual(JSON.stringify({ cats, tools }), before);
});

check('重复分类 id 只取第一个，工具只出现一次', () => {
  const cats = [{ id: 'a', name: '甲' }, { id: 'a', name: '重复' }];
  const groups = groupWorkbenchTools([{ cat: 'a', name: 'A1' }], cats);
  assert.strictEqual(groups.length, 1);
  assert.strictEqual(groups[0].name, '甲');
  assert.strictEqual(groups[0].tools.length, 1);
});

console.log('\n通过 ' + passed + ' / 失败 0 / 共 ' + passed);
