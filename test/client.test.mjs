import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import vm from 'node:vm'

test('client bundle registers sidebar delete entries and the confirmation overlay', async () => {
  const source = await readFile(new URL('../client.js', import.meta.url), 'utf8')
  let definition
  const window = {
    __ModuleLoader__: {
      load(value) {
        definition = value
      },
    },
  }
  vm.runInNewContext(source, { window, console })
  assert.equal(definition.id, 'dsh-archive-delete')

  const React = {
    createElement: (type, props, ...children) => ({ type, props, children }),
    useState: value => [value, () => {}],
    useEffect: () => {},
  }
  const plugin = definition.factory(name => {
    if (name === 'react') return React
    throw new Error(`unexpected module: ${name}`)
  })
  assert.deepEqual([...plugin.inject], ['slots', 'locale'])

  const registered = []
  const dictionaries = []
  plugin.apply({
    effect(fn) { return fn() },
    locale: {
      register(namespace, values) {
        dictionaries.push({ namespace, values })
        return () => {}
      },
    },
    slots: {
      inject(_name, fn) { return fn() },
      register(entry, component) {
        registered.push({ entry, component })
        return () => {}
      },
    },
  })

  assert.equal(dictionaries.length, 1)
  assert.equal(dictionaries[0].namespace, 'archiveDelete')
  assert.equal(dictionaries[0].values.zh['menu.delete'], '删除会话')

  const menu = registered.find(item => item.entry.name === 'sidebar.workspaces.session.menu.item')
  const row = registered.find(item => item.entry.name === 'sidebar.workspaces.session.row.action')
  const overlay = registered.find(item => item.entry.name === 'shell.overlay')
  assert.equal(menu.entry.id, 'archive-delete')
  assert.equal(menu.entry.order, 460)
  assert.equal(menu.entry.locale, 'archiveDelete')
  assert.equal(row.entry.id, 'archive-delete')
  assert.equal(row.entry.order, 300)
  assert.equal(overlay.entry.id, 'archive-delete-dialog')
  assert.equal(typeof menu.component, 'function')
  assert.equal(typeof row.component, 'function')
  assert.equal(typeof overlay.component, 'function')
})
