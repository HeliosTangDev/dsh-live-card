import test from 'node:test';
import assert from 'node:assert/strict';
import { sessionRows } from '../tracker.js';

// 2026-12-02：本人要求「多会话定一个排序（名称拼音），只变动箭头」——
// 行序不许跟着状态/当前会话跳，当前会话只靠 ▸ 标出来。

test('sessionRows：按标题拼音排，当前会话不再顶到最前', () => {
  const rows = sessionRows({
    currentId: 'c',
    list: [
      { sessionId: 'a', title: '线性代数', phase: 'running_tool', updatedAt: 3 },
      { sessionId: 'b', title: '数据结构与算法导论', phase: 'waiting_approval', updatedAt: 2 },
      { sessionId: 'c', title: '大学物理预习报告', phase: 'thinking', updatedAt: 1 },
    ],
  });
  // 大(d) < 数(s) < 线(x)
  assert.deepEqual(rows.map((r) => r.sessionId), ['c', 'b', 'a']);
  assert.equal(rows[0].title, '大学物理预习报告', '标题要跟着行下发（客户端不再只能靠 byId 兜底）');
  assert.equal(rows.filter((r) => r.isCurrent).length, 1);
});

test('sessionRows：切换当前会话时行序不变（只有箭头动）', () => {
  const list = [
    { sessionId: 'a', title: '线性代数', phase: 'running_tool' },
    { sessionId: 'b', title: '大学物理预习报告', phase: 'idle' },
  ];
  const one = sessionRows({ list, currentId: 'a' }).map((r) => r.sessionId);
  const two = sessionRows({ list, currentId: 'b' }).map((r) => r.sessionId);
  assert.deepEqual(one, two, '当前会话换了，行序必须一样');
  assert.deepEqual(one, ['b', 'a']);
  assert.deepEqual(sessionRows({ list, currentId: 'b' }).map((r) => r.isCurrent), [true, false]);
});

test('sessionRows：没标题时按 id 兜底，不抛错', () => {
  const rows = sessionRows({ list: [{ sessionId: 'z-session' }, { sessionId: 'a-session' }] });
  assert.equal(rows.length, 2);
  assert.equal(rows[0].sessionId, 'a-session');
});

test('sessionRows：excludeCurrent 时当前会话被排掉（本窗口正在看的不列为待看）', () => {
  const list = [
    { sessionId: 'a', title: '线性代数' },
    { sessionId: 'b', title: '大学物理预习报告' },
  ];
  assert.deepEqual(sessionRows({ list, currentId: 'a', excludeCurrent: true }).map((r) => r.sessionId), ['b']);
  assert.equal(sessionRows({ list, currentId: 'a' }).length, 2, '默认不排，别的调用方还能拿到当前行');
});
