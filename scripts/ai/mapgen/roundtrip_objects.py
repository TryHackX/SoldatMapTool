"""CPU library check. Run with DATASET OUT.jsonl [--regions], then pass both paths to roundtrip-objects.ts."""
import argparse
import collections
import json
import os

os.environ['CUDA_VISIBLE_DEVICES'] = '-1'
import data
import objects


def connectivity(library):
    from worker import regions_of
    import torch

    maps = same = total = valid = missing = 0
    for i, row in enumerate(library.records):
        labels = regions_of(torch.from_numpy(library.planes(i)[0].copy())).numpy()
        points = []
        for team, x, y in row['spawns']:
            marker = data.MARKER_OF_TEAM.get(int(team))
            if marker is None:
                continue
            c, r = int((x - row['left']) // 4), int((y - row['top']) // 4)
            label = labels[r, c] if 0 <= c < row['width'] and 0 <= r < row['height'] else 0
            points.append((objects.SPAWN_ORDER.index(marker), c // 16, r, c, int(label)))
        if not points or min(points)[0] >= 6:
            continue
        maps += 1
        first = min(points)[-1]
        missing += first == 0
        total += len(points)
        valid += sum(first > 0 and p[-1] > 0 for p in points)
        same += sum(first > 0 and p[-1] == first for p in points)
    print(dict(maps=maps, same=same, all=total, valid=valid, anchorMiss=missing))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('dataset')
    parser.add_argument('out')
    parser.add_argument('--regions', action='store_true')
    args = parser.parse_args()
    library = data.Library(args.dataset)
    if args.regions:
        connectivity(library)
    vocab = objects.build_vocabulary((library.row(i) for i, r in enumerate(library.records) if not r['holdout']),
                                     library.meta.get('boxes'))
    old = objects.Vocabulary(vocab.assets, vocab.textures, vocab.colours, vocab.asset_sizes, version=4)
    with open(args.out, 'w', encoding='utf-8') as out:
        for i in range(len(library)):
            row = library.row(i)
            sources = []
            tokens = objects.tokenise(vocab, row, 0., sources=sources)
            back = objects.detokenise(vocab, tokens, row['left'], row['top'])
            assert len(back['props']) == len(sources) and not back['colliders']
            # Count how many rows the budget removed, separately from the picture palette.
            names = [p['file'].lower() for p in row['props']]
            uses = collections.Counter(n for n in names if n in vocab.asset_index)
            palette = dict(uses.most_common(objects.MAX_PALETTE))
            uses[objects.COLLIDER] = len(row['colliders'])
            earlier = objects.tokenise(old, row, 0.)
            before = objects.detokenise(old, earlier, row['left'], row['top'])
            extra = sum(n for _, n in uses.most_common(objects.MAX_PALETTE)) - len(before['props']) - len(before['colliders'])
            info = dict(key=row['key'], sources=sources, classes=[objects.classify(p) for p in row['props']],
                        palette=[j for j, name in enumerate(names) if name not in palette],
                        lengths=[len(earlier), len(tokens), len(earlier) + 11 * extra,
                                 len(tokens) + 12 * (sum(palette.values()) - len(sources))], back=back)
            print(json.dumps(info, separators=(',', ':')), file=out)


if __name__ == '__main__':
    main()
