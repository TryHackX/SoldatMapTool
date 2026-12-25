"""Train the map mode recogniser."""
import datetime
import json
import sys
import torch
from gpu_budget import configure
from spatial_model import read_samples, spatial_bank, train_spatial
from texts import in_english

source, target, preference = sys.argv[1:]
device = ("cuda" if torch.cuda.is_available() else "cpu") if preference == "auto" else preference
# One measured memory budget for every trainer. The fast-math flags change speed only.
print('GPU budget', configure(device, threads=2))
rows, rasters = read_samples(source)
fields = spatial_bank(rasters, device) if len(rows) >= 128 else None
del rasters
evaluation = dict(version='maps-v1', rows=[], rowsWeak=[], rowsOwner=[])
spatial, recognition = train_spatial(rows, device, fields, evaluation)
if not spatial:
    sys.exit(in_english('too_few_maps_to_learn_from_previous'))
with open(target, "x", encoding="utf-8") as file:
    json.dump(dict(version=1, device=device, created=datetime.datetime.now(datetime.timezone.utc).isoformat(),
                   evaluation=evaluation, spatial=spatial, recognition=recognition), file, allow_nan=False)
