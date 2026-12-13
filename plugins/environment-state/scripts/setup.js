#!/usr/bin/env node
// setup スキルが呼ぶ、設定の書き込み、ネットワークの登録、タスクの登録と解除をするスクリプト。
// 使い方: node setup.js <detect|status|items|add-network|register|unregister|remove-files> [引数]
const childProcess = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { CONFIG_PATH, DIRECTORY, ITEMS, STATE_PATH, loadConfig, readJson, readRawConfig, writeJson } = require('./lib/files');

const TASK_NAME = '\\ochx1306\\environment-state';
// タスクが書く項目。時刻とディスクはフックがその場で読むため、タスクは要らない
const COLLECTED_ITEMS = ['battery', 'network', 'cpu'];
// 電源につないだり外したりしたとき（System の Kernel-Power の ID 105）
const POWER_EVENT_QUERY = "*[System[Provider[@Name='Microsoft-Windows-Kernel-Power'] and EventID=105]]";
// ネットワークの接続と切断（NetworkProfile の ID 10000 と 10001）
const NETWORK_EVENT_QUERY = '*[System[(EventID=10000 or EventID=10001)]]';

/**
 * PowerShell の読み込みのスクリプトを実行する
 *
 * 結果の JSON を解析して返す。
 *
 * @param {string[]} flags
 * @returns {{battery?: object, network?: {names?: string[], error?: string}}}
 */
function runWindowsCollector(flags) {
  const output = childProcess.execFileSync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, 'collect-windows.ps1'), ...flags],
    { encoding: 'utf8', windowsHide: true, timeout: 30_000 },
  );
  return JSON.parse(output);
}

/**
 * XML の特別な意味の文字を、文字参照に置き換えてエスケープする
 *
 * @param {string} text
 * @returns {string}
 */
function escapeXml(text) {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
}

/**
 * イベントのログの購読の条件を、タスクのトリガーの XML に組み立てる
 *
 * @param {string} log
 * @param {string} query
 * @returns {string}
 */
function buildEventTrigger(log, query) {
  const subscription = `<QueryList><Query Id="0" Path="${log}"><Select Path="${log}">${query}</Select></Query></QueryList>`;
  return `    <EventTrigger>\n      <Enabled>true</Enabled>\n      <Subscription>${escapeXml(subscription)}</Subscription>\n    </EventTrigger>`;
}

/**
 * 設定で選んだ項目に合わせて、タスク スケジューラーに登録するタスクの XML を組み立てる
 *
 * サインイン、5 分ごと、選んだ項目に関わるイベント（電池なら電源の変更、ネットワークなら接続と切断）で動かす。
 * node はコンソールの窓を開くため、`conhost.exe --headless` から起動する。
 *
 * @param {{battery: boolean, network: boolean}} items
 * @returns {string}
 */
function buildTaskXml(items) {
  const user = escapeXml(`${process.env.USERDOMAIN ?? os.hostname()}\\${os.userInfo().username}`);
  const start = new Date().toISOString().slice(0, 19);
  const triggers = [
    `    <LogonTrigger>\n      <Enabled>true</Enabled>\n      <UserId>${user}</UserId>\n    </LogonTrigger>`,
    `    <TimeTrigger>\n      <Repetition>\n        <Interval>PT5M</Interval>\n        <StopAtDurationEnd>false</StopAtDurationEnd>\n      </Repetition>\n      <StartBoundary>${start}</StartBoundary>\n      <Enabled>true</Enabled>\n    </TimeTrigger>`,
  ];
  if (items.battery) {
    triggers.push(buildEventTrigger('System', POWER_EVENT_QUERY));
  }
  if (items.network) {
    triggers.push(buildEventTrigger('Microsoft-Windows-NetworkProfile/Operational', NETWORK_EVENT_QUERY));
  }
  const argumentsText = escapeXml(`--headless "${process.execPath}" "${path.join(__dirname, 'collect.js')}"`);
  return `<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.4" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo>
    <Description>Claude Code の environment-state プラグインのために、電池、ネットワーク、CPU の状態を書く</Description>
  </RegistrationInfo>
  <Triggers>
${triggers.join('\n')}
  </Triggers>
  <Principals>
    <Principal id="Author">
      <UserId>${user}</UserId>
      <LogonType>InteractiveToken</LogonType>
      <RunLevel>LeastPrivilege</RunLevel>
    </Principal>
  </Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <StartWhenAvailable>true</StartWhenAvailable>
    <ExecutionTimeLimit>PT1M</ExecutionTimeLimit>
    <Priority>4</Priority>
    <Hidden>true</Hidden>
  </Settings>
  <Actions Context="Author">
    <Exec>
      <Command>conhost.exe</Command>
      <Arguments>${argumentsText}</Arguments>
    </Exec>
  </Actions>
</Task>
`;
}

/**
 * schtasks を実行する
 *
 * 失敗したときは、標準エラー出力の内容を付けて例外を投げる。
 *
 * @param {string[]} args
 * @returns {string}
 */
function runSchtasks(args) {
  const result = childProcess.spawnSync('schtasks.exe', args, { encoding: 'utf8', windowsHide: true });
  if (result.status !== 0) {
    throw new Error(`schtasks ${args[0]} に失敗した: ${(result.stderr || result.stdout).trim()}`);
  }
  return result.stdout;
}

/**
 * タスクが登録されているかを判定する
 *
 * @returns {boolean}
 */
function isTaskRegistered() {
  return childProcess.spawnSync('schtasks.exe', ['/Query', '/TN', TASK_NAME], { windowsHide: true }).status === 0;
}

/**
 * 設定に合わせてタスクを作成する
 *
 * 作成したら、すぐに 1 回実行する。同じ名前のタスクがあれば置き換える。タスクの要る項目（電池、ネットワーク、CPU）を 1 つも選んでいなければ、タスクを削除する。
 */
function createTask() {
  if (process.platform !== 'win32') {
    throw new Error('タスクの登録は Windows だけに対応している');
  }
  const { config, error } = loadConfig();
  if (config === null) {
    throw new Error(error ?? `${CONFIG_PATH} がない。先に items で項目を選ぶ`);
  }
  if (!COLLECTED_ITEMS.some((name) => config.items[name])) {
    deleteTask();
    process.stdout.write('タスクの要る項目を選んでいないため、タスクを登録しない\n');
    return;
  }
  const xmlPath = path.join(DIRECTORY, 'task.xml');
  fs.mkdirSync(DIRECTORY, { recursive: true });
  // schtasks は、宣言のとおり UTF-16 の XML を読むため、BOM 付きの UTF-16LE で書く
  fs.writeFileSync(xmlPath, Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(buildTaskXml(config.items), 'utf16le')]));
  runSchtasks(['/Create', '/TN', TASK_NAME, '/XML', xmlPath, '/F']);
  fs.rmSync(xmlPath);
  runSchtasks(['/Run', '/TN', TASK_NAME]);
  process.stdout.write(`タスク ${TASK_NAME} を登録し、1 回動かした\n`);
}

/**
 * タスクを削除する
 *
 * 登録されていなければ、何もしない。
 */
function deleteTask() {
  if (process.platform === 'win32' && isTaskRegistered()) {
    runSchtasks(['/Delete', '/TN', TASK_NAME, '/F']);
    process.stdout.write(`タスク ${TASK_NAME} の登録を解除した\n`);
  }
}

/**
 * 渡す項目を、設定のファイルに書き込む
 *
 * 渡した項目を true、ほかの項目を false にする。ネットワークの一覧などのほかの値は保持する。
 *
 * @param {string[]} names
 */
function writeItems(names) {
  const unknown = names.filter((name) => !ITEMS.includes(name));
  if (unknown.length > 0) {
    throw new Error(`知らない項目: ${unknown.join(', ')}。使える項目: ${ITEMS.join(', ')}`);
  }
  const raw = readRawConfig();
  writeJson(CONFIG_PATH, { ...raw, items: Object.fromEntries(ITEMS.map((name) => [name, names.includes(name)])) });
  process.stdout.write(`${CONFIG_PATH} の項目を書き込んだ: ${names.join(', ') || '（なし）'}\n`);
}

/**
 * いま接続しているネットワークを、家、職場、テザリングのどれかの一覧に追加する
 *
 * 名前は手で書き写さず、読み込んだ値をそのまま使う。Wi-Fi なら SSID、そうでなければ接続の表示名を使う。
 *
 * @param {string} kind home、work、tethering のどれか
 */
function addCurrentNetwork(kind) {
  const labels = { home: '家', work: '職場', tethering: 'テザリング' };
  if (!Object.hasOwn(labels, kind)) {
    throw new Error('add-network には home、work、tethering のどれかを渡す');
  }
  const { network } = runWindowsCollector(['-Network']);
  const name = network?.names?.[0];
  if (name === undefined) {
    throw new Error(`いまのネットワークを読めない: ${network?.error ?? 'つながっていない'}`);
  }
  const raw = readRawConfig();
  const known = { home: [], work: [], tethering: [], ...raw.network };
  if (!known[kind].includes(name)) {
    known[kind] = [...known[kind], name];
  }
  writeJson(CONFIG_PATH, { ...raw, network: known });
  process.stdout.write(`いまのネットワークを ${kind} に登録した（${labels[kind]}の一覧は ${known[kind].length} 件）\n`);
}

/**
 * パソコンに電池があるかと、いまのネットワークを、選ぶ参考に表示する
 */
function showDetected() {
  if (process.platform !== 'win32') {
    process.stdout.write('Windows でないため、電池とネットワークは読めない\n');
    return;
  }
  const { battery, network } = runWindowsCollector(['-Battery', '-Network']);
  process.stdout.write(`${JSON.stringify({ battery, networkConnected: (network?.names?.length ?? 0) > 0 }, null, 2)}\n`);
}

/**
 * 設定、状態の記録、タスクの登録を表示する
 */
function showStatus() {
  const { config, error } = loadConfig();
  process.stdout.write(
    `${JSON.stringify(
      {
        configPath: CONFIG_PATH,
        configError: error,
        items: config?.items ?? null,
        registeredNetworks:
          config === null
            ? null
            : { home: config.network.home.length, work: config.network.work.length, tethering: config.network.tethering.length },
        state: readJson(STATE_PATH),
        taskRegistered: process.platform === 'win32' ? isTaskRegistered() : null,
      },
      null,
      2,
    )}\n`,
  );
}

const [command, ...args] = process.argv.slice(2);
try {
  if (command === 'detect') {
    showDetected();
  } else if (command === 'status') {
    showStatus();
  } else if (command === 'items') {
    writeItems(args.flatMap((arg) => arg.split(',')).filter(Boolean));
  } else if (command === 'add-network') {
    addCurrentNetwork(args[0]);
  } else if (command === 'register') {
    createTask();
  } else if (command === 'unregister') {
    deleteTask();
  } else if (command === 'remove-files') {
    fs.rmSync(DIRECTORY, { recursive: true, force: true });
    process.stdout.write(`${DIRECTORY} を削除した\n`);
  } else {
    throw new Error('使い方: node setup.js <detect|status|items|add-network|register|unregister|remove-files> [引数]');
  }
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
}
