#!/usr/bin/env node
// タスク スケジューラーから動かし、時間のかかる項目（電池、ネットワーク、CPU）を調べて state.json に書く。
// フックはメッセージごとに state.json を読むだけにし、PowerShell の起動（1 秒以上）を待たせないため。
const childProcess = require('child_process');
const crypto = require('crypto');
const path = require('path');
const { STATE_PATH, loadConfig, readJson, writeJson } = require('./lib/files');

const PLUGIN_VERSION = require('../.claude-plugin/plugin.json').version;
// CPU の速さを測る計算の量。2026-12-11 の手元（i7-13700H）で約 30 ms で、毎回の負担にならない大きさ
const BENCHMARK_BYTES = 8 * 1024 * 1024;
const BENCHMARK_ROUNDS = 4;
const BENCHMARK_REPEATS = 3;
// 普段の速さを求めるために覚えておく、電源の状態ごとの測定値の数。5 分ごとに測ると約 1 日分
const HISTORY_LIMIT = 288;

/**
 * 数の一覧の中央値を返す
 *
 * 数が偶数個のときは、中央の 2 つの平均にする。
 *
 * @param {number[]} values 空でない一覧
 * @returns {number}
 */
function getMedian(values) {
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

/**
 * 決まった量の SHA-256 の計算にかかる時間を返す
 *
 * 一時的な揺れを除くため、数回測った中央値にする。
 *
 * @returns {number} ミリ秒
 */
function getBenchmarkDuration() {
  const data = Buffer.alloc(BENCHMARK_BYTES, 1);
  const durations = [];
  for (let repeat = 0; repeat < BENCHMARK_REPEATS; repeat += 1) {
    const start = process.hrtime.bigint();
    for (let round = 0; round < BENCHMARK_ROUNDS; round += 1) {
      crypto.createHash('sha256').update(data).digest();
    }
    durations.push(Number(process.hrtime.bigint() - start) / 1e6);
  }
  return getMedian(durations);
}

/**
 * Windows の電池とネットワークの名前を、PowerShell で読み込む
 *
 * 読めなければ、項目ごとに error を入れた値を返す。
 *
 * @param {{battery: boolean, network: boolean}} items
 * @returns {{battery?: object, network?: object}}
 */
function readWindowsState(items) {
  const flags = [items.battery ? '-Battery' : null, items.network ? '-Network' : null].filter(Boolean);
  try {
    const output = childProcess.execFileSync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, 'collect-windows.ps1'), ...flags],
      { encoding: 'utf8', windowsHide: true, timeout: 30_000 },
    );
    return JSON.parse(output);
  } catch (error) {
    const failure = { error: error instanceof Error ? error.message : String(error) };
    return { battery: items.battery ? failure : undefined, network: items.network ? failure : undefined };
  }
}

/**
 * 設定で選んだ項目を調べて、状態のファイルに書き込む
 */
function writeCollectedState() {
  const { config } = loadConfig();
  if (config === null) {
    return;
  }
  const previous = readJson(STATE_PATH) ?? {};
  const state = { pluginVersion: PLUGIN_VERSION, collectedAt: new Date().toISOString() };

  if (config.items.battery || config.items.network) {
    if (process.platform === 'win32') {
      Object.assign(state, readWindowsState(config.items));
    } else {
      const unsupported = { error: 'Windows でないため読めない' };
      if (config.items.battery) state.battery = unsupported;
      if (config.items.network) state.network = unsupported;
    }
  }
  if (config.items.cpu) {
    const milliseconds = getBenchmarkDuration();
    // Windows は電池のときに裏のプロセスを遅くするため、普段の速さを電源の状態ごとに分けて持つ。
    // 電池を選んでいないときは、電源の状態がわからないため、1 つにまとめる
    const powerSource = state.battery?.status === 2 ? 'ac' : state.battery?.status === 1 ? 'battery' : 'unknown';
    const histories = { ...previous.cpu?.histories };
    histories[powerSource] = [...(histories[powerSource] ?? []), milliseconds].slice(-HISTORY_LIMIT);
    // 普段の速さは、その電源の状態での最近の値の中央値とする。たまたま速かった 1 回や遅かった 1 回に引きずられないため
    state.cpu = { milliseconds, baselineMilliseconds: getMedian(histories[powerSource]), powerSource, histories };
  }
  writeJson(STATE_PATH, state);
}

writeCollectedState();
