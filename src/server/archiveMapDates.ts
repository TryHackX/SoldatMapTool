import path from 'node:path';
import fs from 'node:fs/promises';
import type {ArchiveCleanMap} from './archiveCleaner';
import {PortableNames} from './archiveBindings';
import {csvCell} from './archiveReview';

export async function writeMapVersions(file:string,maps:readonly ArchiveCleanMap[]) {
    const groups=new Map<string,ArchiveCleanMap[]>();
    for (const row of maps) {
        if (!row.output || !row.outputSha256) continue;
        const key=new PortableNames().allocate(path.posix.basename(row.source),'.pms',row.outputSha256,28);
        const entries=groups.get(key)??[];entries.push(row);groups.set(key,entries);
    }
    const lines=[['Map name','File in package','Preferred version','File date (UTC)','Source','Map SHA-256 in package'].map(csvCell).join(';')];
    for (const key of [...groups.keys()].sort()) {
        const rows=groups.get(key)!;
        if (new Set(rows.map(r=>r.outputSha256)).size<2) continue;
        rows.sort(compareMapEditions);
        const preferred=rows[0].outputSha256;
        for(const r of rows) {
            lines.push([key,r.output,r.outputSha256===preferred?'yes':'',r.sourceMtimeMs?new Date(r.sourceMtimeMs).toISOString():'',r.source,r.outputSha256].map(csvCell).join(';'));
        }
    }
    await fs.writeFile(file,'\uFEFF'+lines.join('\r\n')+'\r\n',{flag:'wx'});
}

export function compareMapEditions(a:ArchiveCleanMap,b:ArchiveCleanMap) {
    const priority=(source:string)=>source.startsWith('@installed/')?2:/\brscs\b/i.test(source)?1:0;
    return Math.trunc(b.sourceMtimeMs??0)-Math.trunc(a.sourceMtimeMs??0) || priority(b.source)-priority(a.source) ||
        (a.source<b.source?-1:a.source>b.source?1:0);
}
