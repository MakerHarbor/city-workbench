import test from 'node:test'
import assert from 'node:assert/strict'
import {enhanceFacade} from '../renderer/architectural-glass.mjs'
import {facadeFragment} from '../renderer/district-facade.mjs'

test('Facade enhancement is deterministic and stays within the original capture budget',()=>{
 const result=enhanceFacade(facadeFragment)
 assert.equal(enhanceFacade(facadeFragment),result)
 assert.equal((result.match(/texture2D\(districtH/g)||[]).length,
              (facadeFragment.match(/texture2D\(districtH/g)||[]).length)
 assert.deepEqual(result.match(/uniform .*;/g),facadeFragment.match(/uniform .*;/g))
 assert.equal((result.match(/void main\(/g)||[]).length,1)
 assert.match(result,/textureLod\(lowEnv,q,cwMip\)/)
 assert.match(result,/textureLod\(highEnv,q,cwMip\)/)
 assert.doesNotMatch(result,/gl_FragCoord|\bclock\b|\btime\b/)
 assert.match(result,/cwGlassWeight/)
 assert.match(result,/cwPartition/)
 assert.match(result,/cwSplice/)
 assert.equal(result.slice(result.lastIndexOf('if(process>.5)')),facadeFragment.slice(facadeFragment.lastIndexOf('if(process>.5)')))
})

test('The adapter rejects wrong, duplicated and already altered shader templates',()=>{
 assert.throws(()=>enhanceFacade(null),TypeError)
 assert.throws(()=>enhanceFacade('void main() {}'),/Incompatible/)
 assert.throws(()=>enhanceFacade(facadeFragment+facadeFragment),/Incompatible/)
 assert.throws(()=>enhanceFacade(enhanceFacade(facadeFragment)),/already enhanced/)
})
