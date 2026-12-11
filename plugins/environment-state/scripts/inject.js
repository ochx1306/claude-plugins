#!/usr/bin/env node
// UserPromptSubmit のフック。設定で選んだ項目の状態を、メッセージごとに文脈へ渡す。
// 時間のかかる項目はタスクが書いた state.json から読み、時刻とディスクはその場で読む。
const fs = require('fs');
const { PROMPTED_SESSIONS_PATH, STATE_PATH, loadConfig, readJson, writeJson } = require('./lib/files');

const PLUGIN_VERSION = require('../.claude-plugin/plugin.json').version;
// タスクは 5 分ごとに書くため、これより古ければ、タスクが動いていないとみなす
const STALE_MINUTES = 15;
// 設定を促した文を渡したセッションを、覚えておく数
const PROMPTED_SESSIONS_LIMIT = 50;
const WEEKDAYS = ['日', '月', '火', '水', '木', '金', '土'];

/**
 * フックの入力（標準入力の JSON）を読み込む
 *
 * 読めなければ、空のオブジェクトを返す。
 *
 * @returns {{session_id?: string, cwd?: string}}
 */
function readHookInput() {
  try {
    return JSON.parse(fs.readFileSync(0, 'utf8'));
  } catch {
    return {};
  }
}

/**
 * 日時を、月と日、曜日、時と分の短い形に整形する
 *
 * @param {Date} date
 * @returns {string}
 */
function formatDateTime(date) {
  const minutes = String(date.getMinutes()).padStart(2, '0');
  return `${date.getMonth() + 1}/${date.getDate()}（${WEEKDAYS[date.getDay()]}）${date.getHours()}:${minutes}`;
}

/**
 * 接続しているネットワークの名前を、設定の一覧と比べて分類する
 *
 * @param {string[]} names
 * @param {{home: string[], work: string[], tethering: string[]}} known
 * @returns {'home'|'work'|'tethering'|'unregistered'|'disconnected'}
 */
function classifyNetwork(names, known) {
  if (names.length === 0) {
    return 'disconnected';
  }
  if (names.some((name) => known.home.includes(name))) {
    return 'home';
  }
  if (names.some((name) => known.work.includes(name))) {
    return 'work';
  }
  if (names.some((name) => known.tethering.includes(name))) {
    return 'tethering';
  }
  return 'unregistered';
}

/**
 * 設定で選んだ項目の状態と、状態に応じた振る舞いの指示の文を組み立てる
 *
 * @param {object} config
 * @param {object|null} state
 * @param {string|undefined} cwd
 * @returns {{facts: string[], notes: string[], instructions: string[]}}
 */
function buildSentences(config, state, cwd) {
  const facts = [];
  const notes = [];
  const instructions = [];
  const { items } = config;
  const collectedLabels = [
    ['battery', '電池'],
    ['network', 'ネットワーク'],
    ['cpu', 'CPU'],
  ]
    .filter(([name]) => items[name])
    .map(([, label]) => label)
    .join('、')
    .replace(/[A-Za-z]$/u, (letter) => `${letter} `);

  if (items.time) {
    facts.push(`いまは ${formatDateTime(new Date())}`);
  }
  if (collectedLabels !== '') {
    if (state === null || typeof state.collectedAt !== 'string') {
      notes.push(`${collectedLabels}の記録がまだない。タスクが動いていなければ、/environment-state:setup で登録し直す`);
    } else {
      const collectedAt = new Date(state.collectedAt);
      const ageMinutes = Math.floor((Date.now() - collectedAt.getTime()) / 60_000);
      notes.push(`${collectedLabels}は ${formatDateTime(collectedAt)} に記録した値`);
      if (ageMinutes > STALE_MINUTES) {
        notes.push(`記録が ${ageMinutes} 分前で古い。タスクが動いていないかもしれない`);
      }
      if (state.pluginVersion !== PLUGIN_VERSION) {
        notes.push('記録したタスクと、いまのプラグインの版が違う。/environment-state:setup で登録し直す');
      }
    }
  }

  if (items.battery) {
    const battery = state?.battery;
    if (battery === undefined || battery.error !== undefined) {
      facts.push('電源の状態は読めない');
    } else if (!battery.present) {
      facts.push('電池のない機器');
    } else if (battery.status === 2) {
      facts.push(`電源につながっている（電池 ${battery.percent}%）`);
    } else if (battery.status === 1) {
      facts.push(`電源につながっていない（電池 ${battery.percent}%）`);
      instructions.push('重いコマンド（テストの全体、ミューテーションテスト、依存のインストールなど）を自分から動かさない');
    } else {
      facts.push(`電源の状態は不明（BatteryStatus=${battery.status}）`);
    }
  }

  if (items.network) {
    const network = state?.network;
    if (network === undefined || network.error !== undefined) {
      facts.push('ネットワークは読めない');
    } else {
      const category = classifyNetwork(network.names ?? [], config.network);
      if (category === 'home') {
        facts.push('ネットワークは家のネットワーク');
      } else if (category === 'work') {
        facts.push('ネットワークは職場のネットワーク');
      } else if (category === 'tethering') {
        facts.push('ネットワークは外にいると思われる（テザリング）');
        instructions.push('大きなダウンロード（依存の追加を伴うインストール、外部のデータの取り込み、Docker のイメージの取得など）を自分から始めない');
      } else if (category === 'unregistered') {
        const homeNote = config.network.home.length === 0 ? '。家のネットワークは、まだ登録していない' : '';
        facts.push(`ネットワークは外にいると思われる（登録していないネットワーク${homeNote}）`);
        instructions.push('認証情報を扱う操作（push、トークンを使う API など）の前に、ひとこと確かめる');
      } else {
        facts.push('ネットワークにつながっていない');
      }
    }
  }

  if (items.cpu) {
    const cpu = state?.cpu;
    if (cpu === undefined) {
      facts.push('CPU の速さは、まだ測っていない');
    } else {
      const ratio = cpu.milliseconds / cpu.baselineMilliseconds;
      if (ratio >= config.cpu.slowRatio) {
        facts.push(`CPU は普段の約 ${ratio.toFixed(1)} 倍遅い`);
        instructions.push('時間切れのような失敗が出たら、パソコンが遅いことを疑い、再起動を勧める');
      } else {
        facts.push('CPU の速さは普段どおり');
      }
    }
  }

  if (items.disk) {
    try {
      const stats = fs.statfsSync(cwd ?? process.cwd());
      const freeGiB = (stats.bavail * stats.bsize) / 2 ** 30;
      if (freeGiB < config.disk.lowGiB) {
        facts.push(`ディスクの空きが少ない（${freeGiB.toFixed(1)} GiB）`);
        instructions.push('大きなファイルを作る作業（ビルド、テストの作業用のコピー、Docker のイメージなど）の前に、空きが少ないことを知らせる');
      } else {
        facts.push(`ディスクの空きは ${Math.floor(freeGiB)} GiB`);
      }
    } catch {
      facts.push('ディスクの空きは読めない');
    }
  }
  return { facts, notes, instructions };
}

/**
 * セッションで、設定を促す文をまだ渡していないかを判定する
 *
 * 渡していなければ、そのセッションを覚えておく。セッションがわからなければ、毎回渡す。
 *
 * @param {string|undefined} sessionId
 * @returns {boolean}
 */
function shouldPromptSetup(sessionId) {
  if (sessionId === undefined) {
    return true;
  }
  const prompted = readJson(PROMPTED_SESSIONS_PATH) ?? [];
  if (prompted.includes(sessionId)) {
    return false;
  }
  writeJson(PROMPTED_SESSIONS_PATH, [...prompted, sessionId].slice(-PROMPTED_SESSIONS_LIMIT));
  return true;
}

/**
 * 文脈に渡す文を、フックの出力の JSON にして標準出力に書き込む
 *
 * @param {string} context
 */
function writeContext(context) {
  process.stdout.write(
    JSON.stringify({ hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: context } }),
  );
}

const input = readHookInput();
const { config, error } = loadConfig();
if (error !== null) {
  writeContext(`環境の状態を渡すプラグイン environment-state の設定に誤りがある: ${error}`);
} else if (config === null) {
  if (shouldPromptSetup(input.session_id)) {
    writeContext(
      '環境の状態（電池、ネットワーク、時刻、CPU、ディスク）を渡すプラグイン environment-state が、まだ設定されていない。このセッションの最初の返事で一度だけ、/environment-state:setup で設定できることをユーザーに伝える。',
    );
  }
} else {
  const { facts, notes, instructions } = buildSentences(config, readJson(STATE_PATH), input.cwd);
  if (facts.length > 0 || notes.length > 0) {
    const sentences = [`パソコンの状態：${facts.join('。')}。`];
    if (notes.length > 0) {
      sentences.push(`（${notes.join('。')}）`);
    }
    if (instructions.length > 0) {
      sentences.push(`このため、${instructions.join('。')}。`);
    }
    writeContext(sentences.join(''));
  }
}
