// Optional maintainer step. Runtime uses the checked-in Three r180 subset.
const fs=require('node:fs'),path=require('node:path')
const base=path.resolve(process.argv[2]||'node_modules')
const es=require(path.join(base,'esbuild'))
const root=path.join(base,'three')
if(JSON.parse(fs.readFileSync(path.join(root,'package.json'))).version!=='0.180.0') throw Error('Use three@0.180.0')
fs.copyFileSync(path.join(root,'LICENSE'),'vendor/THREE-LICENSE.txt')
const names=[...new Set([...fs.readFileSync('renderer/viewer.js','utf8').matchAll(/\bT\.(\w+)/g)].map(m=>m[1]))]
for (const [key,defs,fmt] of [['three',names,'iife'],['polygon',['ShapeUtils','Vector2'],'esm']]){
 const args={stdin:{contents:'export {'+defs.join(',')+'} from "three"',resolveDir:base},
  bundle:true,format:fmt,minify:true,legalComments:'inline',outfile:'vendor/'+key+(fmt==='esm'?'.mjs':'.js')}
 if(fmt==='iife')args.globalName='THREE'
 es.buildSync(args)
}
