import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const launcher = fileURLToPath(new URL('../shiplight/scripts/cli.cjs', import.meta.url))

function project(t: Parameters<Parameters<typeof test>[1]>[0], packages: string[]) {
  const cwd = mkdtempSync(join(tmpdir(), 'shiplight-selector-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  for (const name of packages) {
    const dir = join(cwd, 'node_modules', name)
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name, version: '1.0.7', bin: { shiplight: './cli.cjs' } }))
    writeFileSync(join(dir, 'cli.cjs'), 'console.log(JSON.stringify({ name: require("./package.json").name, args: process.argv.slice(2) }))')
  }
  return { cwd, run: (...args: string[]) => spawnSync(process.execPath, [launcher, ...args], { cwd, encoding: 'utf8' }) }
}

for (const packages of [['shiplight'], ['shiplightai'], ['shiplightai', 'shiplight']]) {
  test(`selects the intended package with ${packages.join(' and ')} installed`, (t) => {
    const { run } = project(t, packages)
    const expected = packages.includes('shiplight') ? 'shiplight' : 'shiplightai'
    const info = run('info')
    assert.equal(info.status, 0, info.stderr)
    assert.equal(JSON.parse(info.stdout).name, expected)
    const result = run('run', 'spec', 'yaml')
    assert.equal(result.status, 0, result.stderr)
    assert.deepEqual(JSON.parse(result.stdout), { name: expected, args: ['spec', 'yaml'] })
  })
}

test('reports a mismatched Playwright config before running a test', (t) => {
  const { cwd, run } = project(t, ['shiplight', 'shiplightai'])
  writeFileSync(join(cwd, 'playwright.config.ts'), "import { shiplightConfig } from 'shiplightai'\n")
  const result = run('run', 'test')
  assert.equal(result.status, 1)
  assert.match(result.stderr, /Playwright.*shiplightai.*shiplight/)
  assert.equal(result.stdout, '')
})

for (const manager of ['npm', 'bun']) {
  test(`restores declared packages under ${manager} with or without a lockfile`, (t) => {
    const { cwd } = project(t, [])
    const tarballs = new Map<string, string>()
    for (const name of ['shiplightai', 'shiplight']) {
      const dir = join(cwd, `source-${name}`)
      mkdirSync(dir)
      writeFileSync(join(dir, 'package.json'), JSON.stringify({ name, version: '1.0.7', files: ['cli.cjs'], bin: { shiplight: 'cli.cjs' } }))
      writeFileSync(join(dir, 'cli.cjs'), 'console.log(require("./package.json").name)\n')
      const pack = spawnSync('npm', ['pack', '--ignore-scripts', '--pack-destination', cwd], { cwd: dir, encoding: 'utf8' })
      assert.equal(pack.status, 0, pack.stderr)
      tarballs.set(name, `file:${join(cwd, pack.stdout.trim())}`)
    }
    const runtime = manager === 'bun' ? 'bun' : 'node'
    for (const names of [['shiplightai'], ['shiplight'], ['shiplightai', 'shiplight']]) {
      const dir = join(cwd, names.join('-'))
      mkdirSync(dir)
      const manifest = JSON.stringify({
        name: 'fixture',
        packageManager: `${manager}@1.0.0`,
        dependencies: Object.fromEntries(names.map((name) => [name, tarballs.get(name)])),
      })
      writeFileSync(join(dir, 'package.json'), manifest)
      const expected = names.includes('shiplight') ? 'shiplight' : 'shiplightai'
      for (const locked of [false, true]) {
        const install = spawnSync(runtime, [launcher, 'info'], { cwd: dir, encoding: 'utf8' })
        assert.equal(install.status, 0, install.stderr)
        assert.equal(JSON.parse(install.stdout).name, expected)
        assert.equal(readFileSync(join(dir, 'package.json'), 'utf8'), manifest)
        const run = spawnSync(runtime, [launcher, 'run', 'spec', 'yaml'], { cwd: dir, encoding: 'utf8' })
        assert.equal(run.status, 0, run.stderr)
        assert.equal(run.stdout.trim(), expected)
        if (!locked) rmSync(join(dir, 'node_modules'), { recursive: true, force: true })
      }
    }
  })
}

test('fresh init requests the OSS package explicitly', (t) => {
  const { cwd } = project(t, [])
  const bin = join(cwd, 'bin')
  mkdirSync(bin)
  for (const command of ['npx', 'bunx']) {
    writeFileSync(join(bin, command), '#!/bin/sh\nprintf "%s\\n" "$@"\n', { mode: 0o755 })
  }
  const env = { ...process.env, PATH: `${bin}:${process.env.PATH}` }
  for (const runtime of ['node', 'bun']) {
    const result = spawnSync(runtime, [launcher, 'init', '.', '--json'], { cwd, env, encoding: 'utf8' })
    assert.equal(result.status, 0, result.stderr)
    assert.deepEqual(result.stdout.trim().split('\n'), [
      runtime === 'bun' ? '--bun' : '-y', '--package', 'shiplight@latest', 'shiplight', 'create', '.', '--json',
    ])
  }
})

test('version lookup and update both target the selected package', (t) => {
  const { cwd } = project(t, ['shiplight', 'shiplightai'])
  const bin = join(cwd, 'bin')
  mkdirSync(bin)
  for (const command of ['npm', 'bun']) {
    writeFileSync(join(bin, command), '#!/bin/sh\nprintf "%s\\n" "$@"\n', { mode: 0o755 })
  }
  const env = { ...process.env, PATH: `${bin}:${process.env.PATH}` }
  for (const manager of ['npm', 'bun']) {
    writeFileSync(join(cwd, 'package.json'), JSON.stringify({
      packageManager: `${manager}@1.0.0`,
      dependencies: { shiplight: '1.0.7', shiplightai: '1.0.7' },
    }))
    const latest = spawnSync(process.execPath, [launcher, 'latest'], { cwd, env, encoding: 'utf8' })
    assert.equal(latest.status, 0, latest.stderr)
    assert.deepEqual(latest.stdout.trim().split('\n'), [manager === 'bun' ? 'info' : 'view', 'shiplight@latest', 'version'])
    const update = spawnSync(process.execPath, [launcher, 'update'], { cwd, env, encoding: 'utf8' })
    assert.equal(update.status, 0, update.stderr)
    assert.deepEqual(update.stdout.trim().split('\n'),
      manager === 'bun' ? ['update', 'shiplight', '--latest'] : ['install', 'shiplight@latest'])
  }
})
