const { spawnSync } = require('node:child_process')
const { existsSync, readFileSync, realpathSync, statSync } = require('node:fs')
const { constants } = require('node:os')
const { delimiter, dirname, isAbsolute, join, relative, resolve } = require('node:path')

const packages = ['shiplight', 'shiplightai']
const lockfiles = {
  bun: ['bun.lock', 'bun.lockb'],
  npm: ['package-lock.json', 'npm-shrinkwrap.json'],
  pnpm: ['pnpm-lock.yaml'],
  yarn: ['yarn.lock'],
}
const cwd = process.cwd()

function readManifest(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'))
  } catch (error) {
    if (error.code === 'ENOENT') return null
    throw error
  }
}

function* ancestors(dir) {
  while (true) {
    yield dir
    const parent = dirname(dir)
    if (parent === dir) return
    dir = parent
  }
}

function resolveCli(dirs) {
  for (const name of packages) {
    for (const dir of dirs) {
      const manifestPath = join(dir, 'node_modules', name, 'package.json')
      const manifest = readManifest(manifestPath)
      if (!manifest) continue
      const bin = typeof manifest.bin === 'string' ? manifest.bin : manifest.bin?.shiplight
      if (manifest.name !== name || typeof manifest.version !== 'string' || typeof bin !== 'string' || !bin) {
        throw new Error(`Invalid ${name} CLI manifest at ${manifestPath}.`)
      }
      const base = dirname(realpathSync(manifestPath))
      const entry = resolve(base, bin)
      const within = relative(base, entry)
      if (!within || within === '..' || within.startsWith('../') || within.startsWith('..\\') ||
          isAbsolute(within) || !existsSync(entry) || !statSync(entry).isFile()) {
        throw new Error(`The ${name} CLI entry is missing or invalid. Reinstall the project dependencies.`)
      }
      return { name, version: manifest.version, entry }
    }
  }
  return null
}

function declaredRoot(dirs, names = packages) {
  for (const dir of dirs) {
    const manifest = readManifest(join(dir, 'package.json'))
    if (['dependencies', 'devDependencies', 'optionalDependencies'].some(
      (kind) => names.some((name) => Object.hasOwn(manifest?.[kind] ?? {}, name)),
    )) return dir
  }
  return null
}

function locked(dir, manager) {
  return lockfiles[manager].some((file) => existsSync(join(dir, file)))
}

function projectManager(dirs) {
  for (const dir of dirs) {
    const manager = readManifest(join(dir, 'package.json'))?.packageManager?.split('@')[0]
    if (manager && Object.hasOwn(lockfiles, manager)) return { manager, dir }
    const detected = Object.keys(lockfiles).filter((candidate) => locked(dir, candidate))
    if (detected.length > 1) throw new Error(`Multiple package manager lockfiles in ${dir}. Set packageManager before continuing.`)
    if (detected.length === 1) return { manager: detected[0], dir }
  }
  return { manager: process.versions.bun ? 'bun' : 'npm', dir: cwd }
}

function invoke(command, args, dir = cwd, redirectOutput = false) {
  const stdio = redirectOutput ? ['inherit', 2, 2] : 'inherit'
  let result
  if (process.platform === 'win32' && ['npm', 'npx', 'pnpm', 'yarn'].includes(command)) {
    // Node installations ship JS entry points beside the npm and npx shims.
    // Run those directly so paths and CLI arguments keep their original meaning.
    const entry = ['npm', 'npx'].includes(command) &&
      (process.env.PATH ?? '').split(delimiter).filter(Boolean)
        .map((folder) => join(folder, 'node_modules', 'npm', 'bin', `${command}-cli.js`))
        .find(existsSync)
    if (entry) {
      result = spawnSync(process.execPath, [entry, ...args], { cwd: dir, stdio })
    } else {
      if (args.some((arg) => !/^[a-z0-9_@./=+:-]+$/i.test(arg))) {
        throw new Error(`Cannot pass these arguments through the Windows ${command} shim. Use a Node installation with npm on PATH.`)
      }
      result = spawnSync(`${command} ${args.join(' ')}`, { cwd: dir, stdio, shell: true })
    }
  } else {
    result = spawnSync(command, args, { cwd: dir, stdio })
  }
  if (result.error) throw result.error
  return result.status ?? (128 + (constants.signals[result.signal] ?? 0))
}

function installDependencies(declared, { manager, dir }) {
  const lockRoot = [...ancestors(declared)].find((parent) => locked(parent, manager))
  const args = !lockRoot ? ['install'] : {
    npm: ['ci'],
    bun: ['install', '--frozen-lockfile'],
    pnpm: ['install', '--frozen-lockfile'],
    yarn: ['install', '--frozen-lockfile'],
  }[manager]
  return invoke(manager, args, lockRoot ?? (dir === cwd ? declared : dir), true)
}

function checkPlaywrightConfig(cli, args) {
  if (!['test', 'debug'].includes(args[0])) return
  const flag = args.findIndex((arg) => arg === '--config' || arg === '-c' || arg.startsWith('--config=') || arg.startsWith('-c='))
  const config = flag === -1 ? cwd : resolve(cwd, args[flag].includes('=') ? args[flag].split('=').slice(1).join('=') : args[flag + 1] || '.')
  if (!existsSync(config)) return
  const file = statSync(config).isDirectory()
    ? ['ts', 'js', 'mts', 'mjs', 'cts', 'cjs'].map((ext) => join(config, `playwright.config.${ext}`)).find(existsSync)
    : config
  if (!file) return
  const other = packages.find((name) => name !== cli.name)
  const importName = new RegExp(`(?:\\bfrom\\s*|\\b(?:require|import)\\s*\\(\\s*|\\[\\s*)['"]${other}(?:/(?:fixture|reporter))?['"]`)
  if (importName.test(readFileSync(file, 'utf8'))) {
    throw new Error(`Playwright config ${file} references ${other}, but the selected CLI is ${cli.name}. Update the config and its Shiplight imports to use ${cli.name} before running this test.`)
  }
}

function main(action, args) {
  if (!['info', 'run', 'init', 'latest', 'update'].includes(action)) {
    throw new Error('Usage: cli.cjs {info|run|init|latest|update} [arguments]')
  }
  const dirs = [...ancestors(cwd)]
  const declared = declaredRoot(action === 'init' ? [cwd] : dirs)
  const resolutionDirs = action === 'init' && !declared ? [cwd] : dirs
  let cli = resolveCli(resolutionDirs)
  const project = () => projectManager(action === 'init' ? [cwd] : dirs)
  if (!cli && declared) {
    const status = installDependencies(declared, project())
    if (status) return status
    cli = resolveCli(resolutionDirs)
    if (!cli) throw new Error('No declared Shiplight CLI resolved after dependency installation.')
  }
  if (!cli && action === 'init') {
    return project().manager === 'bun'
      ? invoke('bunx', ['--bun', '--package', 'shiplight@latest', 'shiplight', 'create', ...args])
      : invoke('npx', ['-y', '--package', 'shiplight@latest', 'shiplight', 'create', ...args])
  }
  if (!cli) throw new Error('No project CLI found. Run /shiplight init to scaffold a new project.')

  if (action === 'info') {
    console.log(JSON.stringify({ name: cli.name, version: cli.version }))
    return 0
  }
  if (action === 'latest' || action === 'update') {
    const { manager } = project()
    if (/-partner\.\d+(?:\+|$)/.test(cli.version)) {
      throw new Error(`${cli.name} ${cli.version} is pinned to its distribution channel. Update it using that channel.`)
    }
    if (action === 'latest') {
      return manager === 'bun'
        ? invoke('bun', ['info', `${cli.name}@latest`, 'version'])
        : invoke('npm', ['view', `${cli.name}@latest`, 'version'])
    }
    const owner = declaredRoot(dirs, [cli.name])
    if (!owner) throw new Error(`Declare ${cli.name} as a project dependency before updating it.`)
    if (manager === 'bun') return invoke('bun', ['update', cli.name, '--latest'], owner)
    if (manager === 'pnpm') return invoke('pnpm', ['update', cli.name, '--latest'], owner)
    if (manager === 'yarn') return invoke('yarn', ['add', `${cli.name}@latest`], owner)
    return invoke('npm', ['install', `${cli.name}@latest`], owner)
  }
  const cliArgs = action === 'init' ? ['create', ...args] : args
  checkPlaywrightConfig(cli, cliArgs)
  return invoke(process.execPath, [cli.entry, ...cliArgs])
}

try {
  process.exitCode = main(process.argv[2], process.argv.slice(3))
} catch (error) {
  console.error(`[shiplight] ${error.message}`)
  process.exitCode = 1
}
