/** Fixed conversion subprocess; the workflow owns cancellation, time and output limits. */
import {readFile,writeFile} from 'node:fs/promises'
import {meshSkp} from './skp.mjs'
const [input,output,report]=process.argv.slice(2)
const result=meshSkp(JSON.parse(await readFile(input,'utf8')))
await writeFile(output,result.bytes,{flag:'wx'})
await writeFile(report,JSON.stringify(result.summary)+'\n',{flag:'wx'})
