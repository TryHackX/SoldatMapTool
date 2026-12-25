import type { PmsMapData, PmsProp, PmsSceneryDef } from './pmsParser';
/** Preserve source padding, unrelated float bits, position and ordering when patching a PMS prop. */
export function patchPropFields(prop: PmsProp, fields: Partial<Pick<PmsProp, 'style' | 'width' | 'height'>>): PmsProp {
    const updated = { ...prop, ...fields };
    if (prop.raw?.byteLength === 44) {
        const raw = Uint8Array.from(prop.raw), view = new DataView(raw.buffer);
        if (fields.style !== undefined)
            view.setUint16(2, fields.style, true);
        if (fields.width !== undefined)
            view.setInt32(4, fields.width, true);
        if (fields.height !== undefined)
            view.setInt32(8, fields.height, true);
        updated.raw = raw;
    }
    return updated;
}

/** Drop only the specified definitions and their placements, even on hidden layers.
 * Unrelated unused definitions and the original draw order stay intact.
 */
export function removeSceneryStyles(map: Pick<PmsMapData, 'props' | 'scenery'>, removed: ReadonlySet<number>) {
    const scenery: PmsSceneryDef[] = [];
    const props: PmsProp[] = [];
    const remap = new Uint32Array(map.scenery.length + 1);
    for (const [i, def] of map.scenery.entries()) {
        if (removed.has(i + 1)) continue;
        remap[i + 1] = scenery.length + 1;
        scenery.push({ ...def, index: scenery.length + 1 });
    }
    for (const prop of map.props) {
        if (prop.style < 1 || prop.style > map.scenery.length) {
            if (prop.active && prop.level <= 2) throw Error('Invalid active prop style');
        } else if (removed.has(prop.style)) continue;
        const style = remap[prop.style] || prop.style;
        const record = style === prop.style ? prop : patchPropFields(prop, { style });
        props.push({ ...record, index: props.length });
    }
    return { props, scenery };
}

/** The objects without those that point at no entry of the scenery list: the game never draws them */
export function propsWithScenery(map: Pick<PmsMapData, 'props' | 'scenery'>) {
    const kept = map.props.filter(p => !p.active || p.level > 2 || (p.style >= 1 && p.style <= map.scenery.length));
    const lostCount = map.props.length - kept.length;
    return { props: lostCount ? kept.map((p, index) => ({ ...p, index })) : map.props, lostCount };
}

export function pruneUnusedScenery(map: Pick<PmsMapData, 'props' | 'scenery'>): {
    props: PmsProp[];
    scenery: PmsSceneryDef[];
    removedCount: number;
} {
    const usage = new Uint32Array(map.scenery.length + 1);
    for (const [i, p] of map.props.entries()) {
        if (!p.active || p.level > 2)
            continue;
        if (!Number.isInteger(p.style) || p.style < 1 || p.style > map.scenery.length)
            throw Error('Invalid active prop style at prop ' + i + ': ' + p.style);
        usage[p.style]++;
    }
    const remap = new Uint32Array(usage.length), scenery: PmsSceneryDef[] = [];
    for (const [i, def] of map.scenery.entries()) {
        if (!usage[i + 1])
            continue;
        const newIndex = scenery.length + 1;
        remap[i + 1] = newIndex;
        scenery.push({ ...def, index: newIndex, usedCount: usage[i + 1] });
    }
    const props = map.props.map(p => {
        const style = remap[p.style] ?? 0;
        return style === p.style ? p : patchPropFields(p, { style });
    });
    return { props, scenery, removedCount: map.scenery.length - scenery.length };
}
