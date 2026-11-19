/** Register the navigation page and restore previously opened conversation tabs. */
import { IconLinkOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import { Panel, WebpagePage } from './Panel.jsx'
import { createFace } from './face.js'
import { zh, en } from './locales.js'
import css from './styles.css'
import { z } from 'zod'

export const inject = ['slots', 'locale', 'sidebarRight', 'sidebarRightTabs', 'uiWorkspace', 'remote']

/** Mount effect-owned registrations; business components never receive a Cordis Context. */
export function apply(ctx) {
  const config = z.object({ maxURLs: z.number().int().positive(), maxImportBytes: z.number().int().positive(), pollIntervalMs: z.number().int().positive() }).parse(globalThis.__DSH_WEBPAGE_PACKAGE_CONFIG__)
  const namespace = 'webpagePackage', id = 'dsh-webpage-package', faces = new Map()
  const lifetime = new AbortController()
  ctx.effect(() => () => lifetime.abort(), 'webpage-package: client lifetime')
  ctx.effect(() => {
    const style = document.createElement('style'); style.textContent = css; document.head.appendChild(style)
    return () => style.remove()
  }, 'webpage-package: styles')
  ctx.effect(() => ctx.locale.register(namespace, { zh, en }), 'webpage-package: dictionaries')
  const t = ctx.locale.bind(namespace)
  ctx.effect(() => ctx.sidebarRightTabs.register({ id, kind: 'webpage-package', title: () => t('title'),
  }), 'webpage-package: tab type')
  const face = sessionId => {
    if (!faces.has(sessionId)) {
      const fetch = (url, init) => (globalThis.__DSH_TRANSPORT__?.fetch ?? globalThis.fetch.bind(globalThis))(url, init)
      const value = createFace(sessionId, config, {
        fetch, storage: globalThis.localStorage,
        pickDirectory: () => ctx.uiWorkspace.pickDirectory(),
        async open(path, kind) {
          if (kind === 'html' || kind === 'markdown') {
            const normalized = path.replace(/\\/g, '/')
            const address = `dsh-resource://file/session/${encodeURIComponent(sessionId)}/${normalized.split('/').map(segment => encodeURIComponent(segment).replaceAll('%3A', ':')).join('/')}`
            ctx.uiWorkspace.openSession(sessionId)
            ctx.sidebarRight.openResourceIn(sessionId, address)
          } else {
            const result = await ctx.remote.session.openWorkspacePath({ path, action: 'open' }, lifetime.signal)
            if (!result.ok) throw new Error(result.error.message)
          }
        },
      })
      faces.set(sessionId, { ...value, viewWorker: workerId => ctx.uiWorkspace.openSession(workerId) })
    }
    return faces.get(sessionId)
  }
  ctx.effect(() => async () => { await Promise.all([...faces.values()].map(value => value.dispose())); faces.clear() }, 'webpage-package: faces')
  ctx.effect(() => ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist', id, order: 7, locale: namespace, label: () => t('title'),
  }, IconLinkOutlineRegular)), 'webpage-package: navigation')
  ctx.effect(() => ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main', key: id, locale: namespace, inject: () => ({ face }),
  }, WebpagePage)), 'webpage-package: main page')
  ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({
    name: 'sidebar.right.pane.tab', key: id, locale: namespace, inject: sessionId => face(sessionId),
  }, Panel)), 'webpage-package: body')
}
