/** Build the browser artifact, using the Harness shell's shared React, store and primitive modules. */
import { build } from 'esbuild'
await build({ entryPoints: ['client/index.jsx'], outfile: 'dist/client.js', bundle: true, format: 'cjs',
  platform: 'browser', target: 'chrome120',
  external: ['react', 'zod', '@deepseek-ai/dsh-client-store', '@deepseek-ai/dsh-client-ui-primitives'],
  loader: { '.css': 'text' }, minify: true, legalComments: 'none',
  banner: { js: 'window.__ModuleLoader__.load({id:"dsh-webpage-package",factory:(require)=>{const module={exports:{}};const exports=module.exports;' },
  footer: { js: 'return module.exports}})' },
})
