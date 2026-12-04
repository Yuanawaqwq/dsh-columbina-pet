const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const deadline = require('./_deadline.cjs');

const root = path.join(__dirname, '..');
const source = fs.readFileSync(path.join(root, 'lib', 'index.js'), 'utf8');
const configStart = source.indexOf('//#region src/host/config.ts');
const configEnd = source.indexOf('function sliceMemoryRounds(', configStart);
const routeStart = source.indexOf('const handlePetRoute =');
const routeEnd = source.indexOf('if (rest === "pet-display")', routeStart);
if (configStart < 0 || configEnd < 0 || routeStart < 0 || routeEnd < 0) {
  throw new Error('Could not find the host config code or PUT /config route');
}

const loadRoute = new Function('deps', `
  const { configPaths, userRoot, userConfigPath, readFileSync, existsSync,
    readdirSync, mkdir, writeFile, decodePathSafely, recordDisplayChange, syncDesktop, applyDiagLogSetting } = deps;
  const ROUTE_PREFIX = '/dsh-columbina-pet-7340';
  const LEGACY_ROUTE_PREFIX = '/dsh-pet-7340';
  ${source.slice(configStart, configEnd)}
  ${source.slice(routeStart, routeEnd)}
  };
  return { handlePetRoute, userConfigUnparsable };
`);

const pet = {
  id: 'main', name: 'Columbina', size: 160, display: 'web', balanceEnabled: false,
  position: { corner: 'bottom-right', marginX: 10, marginY: 10 },
};
const body = JSON.stringify({ pets: [pet] });
const overlay = '// user layer\n{"diagLog":"custom.log"}';
const corrupt = '{"diagLog":';
let pass = 0;
let fail = 0;

function check(ok, name, detail = '') {
  if (ok) pass++;
  else fail++;
  console.log(`  ${ok ? 'ok' : 'FAIL'}  ${name}${detail ? ` (${detail})` : ''}`);
}

async function run() {
  deadline.arm(20000, 'config PUT 用例（有 await put() 没结算）');
  const userRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'columbina-config-put-'));
  const configPaths = {
    defaultFile: path.join(root, 'assets', 'config.jsonc'),
    userFile: path.join(userRoot, 'main-config.jsonc'),
    legacyUserFile: path.join(userRoot, 'main-config.json'),
    petDir: path.join(userRoot, 'pet'),
  };
  const { userFile, legacyUserFile } = configPaths;
  const reads = [];
  const diagReloads = [];
  let afterRead;
  const { handlePetRoute, userConfigUnparsable } = loadRoute({
    configPaths, userRoot, userConfigPath: userFile,
    existsSync: fs.existsSync, readdirSync: fs.readdirSync,
    readFileSync(file, encoding) {
      reads.push(file);
      const data = fs.readFileSync(file, encoding);
      afterRead?.(file);
      return data;
    },
    mkdir: fs.promises.mkdir, writeFile: fs.promises.writeFile,
    decodePathSafely: decodeURIComponent, recordDisplayChange() {}, syncDesktop() {},
    applyDiagLogSetting(file) { diagReloads.push(fs.readFileSync(file, "utf8")); },
  });
  const put = (payload = body, query = '') =>
    handlePetRoute(`/dsh-columbina-pet-7340/config${query}`, 'PUT', payload);
  const saved = () => JSON.parse(fs.readFileSync(userFile, 'utf8'));

  try {
    fs.writeFileSync(userFile, overlay);
    const normal = await put();
    check(normal.status === 200 && normal.obj.main.pets[0].size === pet.size, 'PUT returns the merged config');
    check(reads.length === 3 && reads.filter((file) => file === userFile).length === 2,
      'PUT reads the user file once before saving and reads the merged response from disk',
      `${reads.length} config file reads, ${reads.filter((file) => file === userFile).length} user file reads`);
    check(saved().diagLog === 'custom.log', 'JSONC comments are accepted and an unknown key survives saving');
    check(diagReloads.length === 1 && JSON.parse(diagReloads[0]).diagLog === 'custom.log',
      'successful PUT reloads diagnostics after writing the user file');
    check((await put('{')).status === 400, 'a malformed request with a healthy config returns 400');

    fs.unlinkSync(userFile);
    fs.writeFileSync(legacyUserFile, overlay);
    const legacy = await put();
    check(legacy.status === 200 && saved().diagLog === 'custom.log', 'legacy .json supplies the previous values');
    check(fs.readFileSync(legacyUserFile, 'utf8') === overlay, 'saving writes the new user file without editing the legacy file');

    fs.writeFileSync(userFile, corrupt);
    reads.length = 0;
    const rejected = await put();
    check(rejected.status === 409 && rejected.obj.needConfirm === true && rejected.obj.userFile === userFile,
      'a corrupt user config requires confirmation');
    check(reads.length === 1, 'the corrupt-file decision requires one read', `${reads.length} config file reads`);
    check(userConfigUnparsable(configPaths) === true, 'the standalone corruption check still reports a damaged config');
    check(fs.readFileSync(userFile, 'utf8') === corrupt, 'rejected writes leave the corrupt bytes in place');
    check((await put('{}', '?force=1')).status === 400, 'force still validates pet fields');
    check((await put(body, '?force=1')).status === 200 && saved().pets[0].id === pet.id,
      'force rebuilds a corrupt user file with valid input');

    fs.writeFileSync(userFile, overlay);
    afterRead = (file) => {
      if (file !== userFile) return;
      afterRead = undefined;
      fs.writeFileSync(userFile, corrupt);
    };
    const changed = await put();
    check(changed.status === 200 && saved().diagLog === 'custom.log',
      'the corruption check and preserved keys come from the same read');
  } finally {
    deadline.disarm();
    for (const file of [userFile, legacyUserFile]) {
      if (fs.existsSync(file)) fs.unlinkSync(file);
    }
    fs.rmdirSync(userRoot);
  }
}

run().catch((error) => {
  fail++;
  console.error(error);
}).finally(() => {
  require('./_done.cjs')(pass, fail);
  console.log(`${pass} passed, ${fail} failed`);
  process.exitCode = fail ? 1 : 0;
});
