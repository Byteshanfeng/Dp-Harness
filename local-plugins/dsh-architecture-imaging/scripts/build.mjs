/** Bundle the isolated panel; React is supplied by the Harness client runtime. */
import { build } from 'esbuild'
await build({ entryPoints: ['client/index.jsx'], outfile: 'dist/client.js', bundle: true, format: 'cjs',
  platform: 'browser', target: 'chrome120', external: ['react'], loader: { '.css': 'text' },
  minify: true, legalComments: 'none',
  banner: { js: 'window.__ModuleLoader__.load({id:"dsh-architecture-imaging",factory:(require)=>{const module={exports:{}};const exports=module.exports;' },
  footer: { js: 'return module.exports}})' },
})
