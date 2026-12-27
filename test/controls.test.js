import test from 'node:test'
import assert from 'node:assert/strict'
import {validInput,validText} from '../public/controls.js'

test('K02 exact input grammar, bounded coordinates and Turkish text',()=>{
  for(const ok of ['key/Tab','key/0','key/End','text/İğne Çöl ŞÜ','point/1023/767',
    'right/0/0','drag/100/110/990/650','scroll/0/0/up'])assert.ok(validInput(ok),ok)
  for(const bad of ['key/ctrl+c','key/F12','key/Tab\n','key/0/1','point/1024/0',
    'point/1/768','point/-1/0','text/a/b','text/a\nb','text/\0','text/',
    'text/'+('a'.repeat(41)),'right/0/0/1','drag/0/0/0','drag/1/2/3/4/5',
    'scroll/0/1/left','scroll/8/2/up/0',null,[],{}])assert.equal(validInput(bad),false)
  assert.equal(validText('İş 2026'),true)
})
