import { homedir } from 'os';
import { randomUUID } from 'crypto';
import { linkSync, unlinkSync, writeFileSync, openSync, closeSync } from 'fs';
import { dirname, extname, join, isAbsolute } from 'path';
import { promisify } from 'util';
import { inflate } from 'zlib';
import * as vscode from 'vscode';
import { callWindowArgs } from '../handlers/helpers';
import { usageSources } from './UsageJobs';
import { evidenceOwner } from './PageChannel';

const decompress = promisify(inflate);
const signature = Buffer.from('89504e470d0a1a0a','hex');
const crcTable = Array.from({length:256}, (_,n) => {
  for (let bit=0; bit<8; bit++) n = (n & 1) ? (0xedb88320 ^ (n >>> 1)) : n >>> 1;
  return n;
});

function crc(bytes: Buffer) {
  let value = -1;
  for (const byte of bytes) value = crcTable[(value ^ byte) & 255] ^ (value >>> 8);
  return (value ^ -1) >>> 0;
}

// Accept only the RGBA, non-interlaced canvas format used by the share sheet.
// Validate every chunk and the bounded raster, discarding ancillary metadata.
async function poster(encoded: string) {
  if (encoded.length > 4000000) return;
  const bytes = Buffer.from(encoded,'base64');
  if (bytes.toString('base64') !== encoded || !bytes.subarray(0,8).equals(signature)) return;
  const parts = [signature];
  const data: Buffer[] = [];
  let height = 0;
  for (let at=8; at+12<=bytes.length;) {
    const length = bytes.readUInt32BE(at);
    const end = at+length+12;
    if (end>bytes.length || crc(bytes.subarray(at+4,end-4))!==bytes.readUInt32BE(end-4)) return;
    const tag = bytes.toString('latin1',at+4,at+8);
    const payload = bytes.subarray(at+8,end-4);
    if (at===8) {
      if (tag!=='IHDR' || length!==13 || payload.readUInt32BE()!==1260 ||
          payload.toString('hex',8)!=='0806000000') return;
      height = payload.readUInt32BE(4);
      if (height<1500 || height>2200) return;
    } else if (tag==='IDAT') {
      data.push(payload);
    } else if (tag==='IEND') {
      if (length || end!==bytes.length || !data.length) return;
      const stride = 1260*4+1;
      const raster = await decompress(Buffer.concat(data),{maxOutputLength:stride*height});
      if (raster.length!==height*stride) return;
      for (let i=0; i<raster.length; i+=stride) if (raster[i]>4) return;
      return Buffer.concat([...parts,bytes.subarray(at,end)]);
    } else if (!/^[a-z][a-zA-Z]{3}$/.test(tag)) return;
    else { at=end; continue; }
    parts.push(bytes.subarray(at,end));
    at=end;
  }
}

function csvBytes(csv: string) {
  if (!csv || csv.length>1000000) return;
  for (const line of csv.split(/\r?\n/)) {
    const [day,source,...fields] = line.split(',');
    if (!/^20\d\d-\d\d-\d\d$/.test(day) || new Date(day).toISOString().slice(0,10)!==day ||
        source!=='All' && !usageSources.includes(source) || fields.length!==7) return;
    if (!fields.slice(0,4).every(v=>/^\d{1,16}$/.test(v)) || !/^\d{0,16}$/.test(fields[4])
        || !/^(?:\d{1,16}(?:\.\d{1,6})?)?$/.test(fields[5]) || !/^\d{0,16}$/.test(fields[6])) return;
  }
  return Buffer.from('\uFEFFDate,Source,Tokens,Input,Output,Cache,Reasoning,USD,Chats\r\n'+csv);
}

function saveNew(path: string, data: Buffer) {
  const tmp = join(dirname(path),'.ccgui-'+randomUUID());
  const fd = openSync(tmp,'wx',0o600);
  try {
    try { writeFileSync(fd,data); } finally { closeSync(fd); }
    linkSync(tmp,path);
  } finally { unlinkSync(tmp); }
}

type Pending = { id: string; timer: NodeJS.Timeout };
export class UsageExport {
  private readonly requests = new WeakMap<vscode.Webview,Pending>();
  release(view: vscode.Webview, id?: string) {
    if (id && this.requests.get(view)?.id !== id) return false;
    clearTimeout(this.requests.get(view)?.timer);
    return this.requests.delete(view);
  }

  async save(view: vscode.Webview, id: string, data: Record<string,unknown>) {
    if (this.requests.has(view)) {
      callWindowArgs(view,'onUsageExport',[id,false]);
      return false;
    }
    const finish = (success: boolean | null) => {
      if (this.requests.get(view)!==pending) return false;
      this.release(view);
      callWindowArgs(view,'onUsageExport',[id,success]);
      return success !== false;
    };
    const pending = {id,timer:setTimeout(()=>finish(false),120000)};
    this.requests.set(view,pending);
    const current = () => this.requests.get(view)===pending && evidenceOwner(view) && vscode.workspace.isTrusted;
    try {
      const format = data.csv!==undefined ? 'csv' : 'png';
      const bytes = typeof data.csv==='string' && data.png===undefined ? csvBytes(data.csv)
        : typeof data.png==='string' && data.csv===undefined && data.action==='save' ? await poster(data.png) : undefined;
      if (!bytes || !current()) return finish(false);
      const name = 'ccgui-usage-'+new Date().toISOString().slice(0,19).replace(/:/g,'-')+'.'+format;
      const target = await vscode.window.showSaveDialog({
        defaultUri:vscode.Uri.file(join(homedir(),name)),filters:{[format.toUpperCase()]:[format]},
      });
      if (!current()) return finish(false);
      if (!target) return finish(null);
      if (target.scheme!=='file' || !isAbsolute(target.fsPath) || extname(target.fsPath).toLowerCase()!=='.'+format) return finish(false);
      saveNew(target.fsPath,bytes);
      return finish(true);
    } catch { return finish(false); }
  }
}
