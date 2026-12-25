"""Optional one-time download. Generation and training never contact the network."""
import hashlib
from pathlib import Path
import urllib.request

REVISION = '7fd15f0689c79d79e38b1c2e2e2370a7bf2761ed'
URL = f'https://huggingface.co/google/siglip-base-patch16-224/resolve/{REVISION}/'
FILES = {'config.json': (432, 'cd85b3d28829722820bcb89a2cfbb4160e55fd359249a3044da724166a8d9688'),
         'preprocessor_config.json': (368, 'd11ccb80f15d358a11bdb070e92e2d889005874b7db15823d5f10d9b2533b14a'),
         'special_tokens_map.json': (409, '2b6a1ff67a27e0df9ac0c7d93250fc0d87431c7b366b3d5669217104f9088a26'),
         'tokenizer.json': (2399357, 'c6e405cb7c670d56636a9402c81023a55bc6c3c53d89cf02b92f5c5005bfe920'),
         'tokenizer_config.json': (711, 'd6423dae508cc3a129d22ea443841c111832a1a73125b8f25ea8736951698bcb'),
         'spiece.model': (798330, '1e5036bed065526c3c212dfbe288752391797c4bb1a284aa18c9a0b23fcaf8ec'),
         'model.safetensors': (812672320, '2c63cb7d1f2e95ba501893cbb8faeb4ea9a3af295498d35097126228659c2af8')}


def verified(path, size, digest):
    if not path.is_file() or path.stat().st_size != size:
        return False
    sha = hashlib.sha256()
    with path.open('rb') as current:
        for chunk in iter(lambda: current.read(1024**2), b''):
            sha.update(chunk)
    return sha.hexdigest() == digest


def download(destination):
    destination.mkdir(parents=True, exist_ok=True)
    for name, (size, digest) in FILES.items():
        path = destination/name
        if verified(path, size, digest):
            continue
        print('Downloading', name, flush=True)
        tmp = path.with_suffix(path.suffix+'.part')
        sha = hashlib.sha256()
        with urllib.request.urlopen(URL+name, timeout=90) as source, tmp.open('wb') as out:
            while chunk := source.read(1024**2):
                out.write(chunk)
                if out.tell() > size:
                    raise ValueError('Unexpected file length')
                sha.update(chunk)
        if tmp.stat().st_size != size or digest and sha.hexdigest() != digest:
            raise ValueError(f'File verification failed for {name}')
        tmp.replace(path)
        print(name, sha.hexdigest(), flush=True)


if __name__ == '__main__':
    import argparse
    parser = argparse.ArgumentParser()
    parser.add_argument('--workspace', type=Path, default=Path(__file__).resolve().parents[2]/'data'/'generator')
    args = parser.parse_args()
    download(args.workspace/'siglip')
