// Maintainer step only. A self-contained ES module for Node and the offline viewer.
const fs=require('node:fs'),path=require('node:path')
const base=path.resolve(process.argv[2]||'node_modules')
const root=path.join(base,'three'),es=require(path.join(base,'esbuild'))
if(JSON.parse(fs.readFileSync(path.join(root,'package.json'))).version!=='0.180.0')throw Error('Expected Three r180')
const license=fs.readFileSync(path.join(root,'LICENSE'),'utf8')
if(license.trim()!==fs.readFileSync('vendor/THREE-LICENSE.txt','utf8').trim())throw Error('Review bundled Three license')
const view=fs.existsSync('renderer/dusk-view.mjs')&&fs.existsSync('renderer/district-buildings.mjs')
const entry=`import * as T from "three"
export * from "three"
export {HDRLoader} from "three/examples/jsm/loaders/HDRLoader.js"
export {OrbitControls} from "three/examples/jsm/controls/OrbitControls.js"
`+(view?`import {startDusk} from "./renderer/dusk-view.mjs"
import {OrbitControls} from "three/examples/jsm/controls/OrbitControls.js"
import {HDRLoader} from "three/examples/jsm/loaders/HDRLoader.js"
if(typeof window!=="undefined"&&document.getElementById('district-data')){
 startDusk(T,OrbitControls,HDRLoader).catch(e=>{window.duskError=String(e);document.querySelector('#loading').textContent=String(e);console.error(e)})
}`:'')
es.buildSync({stdin:{contents:entry,resolveDir:process.cwd()},nodePaths:[base],bundle:true,format:'esm',minify:true,legalComments:'inline',banner:{js:'/*\n'+license+'\n*/'},outfile:'vendor/dusk-three.mjs'})
console.log('Bundled Three r180, viewer',view)
