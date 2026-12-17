import os from 'node:os'
import path from 'node:path'
import fs from 'fs-extra'
import slash from 'slash'
import type puppeteer from 'puppeteer'
import { beforeAll, afterAll, describe, test, expect } from 'vitest'
import {
  expectByPolling,
  getComputedColor,
  getEl,
  getText,
  killServer,
  postTest,
  preTest,
  startServer,
  updateFile
} from './util'

beforeAll(async () => {
  await preTest()
})

afterAll(postTest)

describe('vite-plugin-vue2', () => {
  describe('dev', () => {
    declareTests(false)
  })

  describe('build', () => {
    declareTests(true)
  })
})

export function declareTests(isBuild: boolean) {
  let page: puppeteer.Page = undefined!

  beforeAll(async () => {
    page = await startServer(isBuild)
  })

  afterAll(async () => {
    await killServer()
  })

  test('SFC <script setup>', async () => {
    const el = await page.$('.script-setup')
    // custom directive
    expect(await getComputedColor(el!)).toBe('rgb(255, 0, 0)')
    // defineProps
    expect(await getText((await page.$('.prop'))!)).toMatch('prop from parent')
    // state
    const button = (await page.$('.script-setup button'))!
    expect(await getText(button)).toMatch('0')
    // click
    await page.click('.script-setup button')
    expect(await getText(button)).toMatch('1')
    if (!isBuild) {
      // hmr
      await updateFile('ScriptSetup.vue', content =>
        content.replace(`{{ count }}`, `{{ count }}!`)
      )
      await expectByPolling(() => getText(button!), '1!')
    }
  })

  if (!isBuild) {
    test('hmr (vue re-render)', async () => {
      const button = await page.$('.hmr-increment')
      await button!.click()
      expect(await getText(button!)).toMatch('>>> 1 <<<')

      await updateFile('hmr/TestHmr.vue', content =>
        content.replace('{{ count }}', 'count is {{ count }}')
      )
      // note: using the same button to ensure the component did only re-render
      // if it's a reload, it would have replaced the button with a new one.
      await expectByPolling(() => getText(button!), 'count is 1')
    })

    test('hmr (vue reload)', async () => {
      await updateFile('hmr/TestHmr.vue', content =>
        content.replace('count: 0', 'count: 1337')
      )
      await expectByPolling(() => getText('.hmr-increment'), 'count is 1337')
    })

    test('hmr (script src change after template-only change)', async () => {
      expect(await getText('.hmr-script-src')).toMatch('from script src')
      // template-only change: re-render
      await updateFile('hmr/TestHmrScriptSrc.vue', content =>
        content.replace('HMR with script src', 'HMR with script src!')
      )
      await expectByPolling(
        async () =>
          (await page.$$eval('h2', els => els.map(e => e.textContent))).join(),
        'HMR with script src!'
      )
      // a change to the script src must reload, not re-render
      await updateFile('hmr/script-src.js', content =>
        content.replace('from script src', 'from updated script src')
      )
      await expectByPolling(
        () => getText('.hmr-script-src'),
        'from updated script src'
      )
    })
  }

  test('SFC <style scoped>', async () => {
    const el = await page.$('.style-scoped')
    expect(await getComputedColor(el!)).toBe('rgb(138, 43, 226)')
    if (!isBuild) {
      await updateFile('css/TestScopedCss.vue', content =>
        content.replace('rgb(138, 43, 226)', 'rgb(0, 0, 0)')
      )
      await expectByPolling(() => getComputedColor(el!), 'rgb(0, 0, 0)')
    }
  })

  test('SFC <style module>', async () => {
    const el = await page.$('.css-modules-sfc')
    expect(await getComputedColor(el!)).toBe('rgb(0, 0, 255)')
    if (!isBuild) {
      await updateFile('css/TestCssModules.vue', content =>
        content.replace('color: blue;', 'color: rgb(0, 0, 0);')
      )
      // css module results in component reload so must use fresh selector
      await expectByPolling(
        () => getComputedColor('.css-modules-sfc'),
        'rgb(0, 0, 0)'
      )
    }
  })

  test('SFC <custom>', async () => {
    expect(await getText('.custom-block')).toMatch('Custom Block')
    expect(await getText('.custom-block-lang')).toMatch('Custom Block')
    expect(await getText('.custom-block-src')).toMatch('Custom Block')
  })

  test('SFC src imports', async () => {
    expect(await getText('.src-imports-script')).toMatch('src="./script.ts"')
    const el = await getEl('.src-imports-style')
    expect(await getComputedColor(el!)).toBe('rgb(119, 136, 153)')
    if (!isBuild) {
      // test style first, should not reload the component
      await updateFile('src-import/style.css', c =>
        c.replace('rgb(119, 136, 153)', 'rgb(0, 0, 0)')
      )
      await expectByPolling(() => getComputedColor(el!), 'rgb(0, 0, 0)')
      // script
      await updateFile('src-import/script.ts', c => c.replace('hello', 'bye'))
      await expectByPolling(() => getText('.src-imports-script'), 'bye from')
      // template
      // todo fix test, file change is only triggered one event.
      // src/node/server/serverPluginHmr.ts is not triggered, maybe caused by chokidar
      // await updateFile('src-import/template.html', (c) =>
      //   c.replace('gray', 'red')
      // )
      // await expectByPolling(
      //   () => getText('.src-imports-style'),
      //   'This should be light red'
      // )
    }
  })

  test('SFC Recursive Component', async () => {
    expect(await getText('.test-recursive-item')).toMatch(/name-1-1-1/)
  })

  test('SFC Async Component', async () => {
    expect(await getText('.async-component-a')).toMatch('This is componentA')
    expect(await getText('.async-component-b')).toMatch('This is componentB')
  })

  test('css v-bind', async () => {
    const el = await getEl('.css-v-bind')
    expect(await getComputedColor(el!)).toBe(`rgb(255, 0, 0)`)
    await el!.click()
    expect(await getComputedColor(el!)).toBe(`rgb(0, 128, 0)`)
    if (!isBuild) {
      // using a new variable in the style changes the injected CSS vars,
      // which live in the compiled script, so the component must reload
      await updateFile('css/TestCssVBind.vue', content =>
        content.replace(
          'color: v-bind(color);',
          'color: v-bind(color);\n  background-color: v-bind(bg);'
        )
      )
      await expectByPolling(
        () =>
          page.$eval('.css-v-bind', e => getComputedStyle(e).backgroundColor),
        'rgb(0, 0, 255)'
      )
    }
  })

  test('css v-bind (tsx script)', async () => {
    const el = await getEl('.css-v-bind-tsx')
    expect(await getComputedColor(el!)).toBe(`rgb(255, 0, 0)`)
    if (!isBuild) {
      // a tsx script is served as its own module in dev, which holds the
      // CSS vars injection and must be reloaded along with the main module
      await updateFile('css/TestCssVBindTsx.vue', content =>
        content.replace(
          'color: v-bind(color);',
          'color: v-bind(color);\n  background-color: v-bind(bg);'
        )
      )
      await expectByPolling(
        () =>
          page.$eval(
            '.css-v-bind-tsx',
            e => getComputedStyle(e).backgroundColor
          ),
        'rgb(0, 0, 255)'
      )
    }
  })

  if (!isBuild) {
    test('server.fs restrictions', async () => {
      // denied by the default `server.fs.deny` (`.env.*`)
      const denied = path.join(__dirname, '../temp/.env.fs-serve')
      // outside of `server.fs.allow`; extensionless so Vite treats it as a JS
      // request and hands it to the plugin's `load` hook
      const outsideDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fs-serve-'))
      const outside = path.join(outsideDir, 'secret')
      await fs.writeFile(denied, 'SECRET=denied')
      await fs.writeFile(outside, 'SECRET=outside')
      try {
        for (const url of [
          '/.env.fs-serve?import&vue&type=script&src=true&lang.js',
          '/.env.fs-serve?import&vue&type=script&lang.js',
          `/@fs${slash(outside)}?vue&type=script&src=true&lang.js`,
          `/@fs${slash(outside)}?vue&type=script&lang.js`
        ]) {
          const res = await fetch(`http://localhost:5173${url}`)
          expect(res.status, url).toBe(403)
          expect(await res.text(), url).not.toContain('SECRET')
        }
      } finally {
        await fs.remove(denied)
        await fs.remove(outsideDir)
      }
    })
  }
}
