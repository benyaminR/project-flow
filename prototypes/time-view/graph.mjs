// PROTOTYPE, throwaway. Adds the graph the app draws for the run to data.json. Usage: node graph.mjs <run home>
import { readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import * as view from '../../src/run-view.ts'
const runHome = resolve(process.argv[2])
const state = JSON.parse(readFileSync(join(runHome, 'state.json'), 'utf8'))
const v = view.buildRunView('guitar3', { runHome, state }, true)
const path = new URL('data.json', import.meta.url)
const data = JSON.parse(readFileSync(path, 'utf8'))
data.graph = v.phases.map((p) => ({ name: p.name, width: p.width, height: p.height, nodes: p.nodes, edges: p.edges.map(({ from, to, x1, y1, x2, y2 }) => ({ from, to, x1, y1, x2, y2 })), items: p.items.map((i) => ({ id: i.id, block: i.block, title: i.title, x: i.x, y: i.y })) }))
data.labels = Object.fromEntries(v.nodes.map((n) => [n.id, n.label]))
writeFileSync(path, JSON.stringify(data))
console.log(v.sentence, '|', v.detail, data.graph.map((p) => [p.name, Math.round(p.width), Math.round(p.height), p.nodes.length, p.items.length]))
