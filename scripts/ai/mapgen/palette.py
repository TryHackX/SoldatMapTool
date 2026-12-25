"""The palette of a map, and bringing the colours of a drawing to it.

The map network is told the style of a library map (flow.py: mean and spread of every latent
channel). That carries the palette only loosely: drawings wander through more hues than any map of
the library. So the trainer also keeps the colours of every training map as nine numbers, and the
worker brings a drawing to the palette of the map whose style it was given.
"""
import math

import numpy as np
import torch


def palette_of(planes):
    """The colours of a map as nine numbers: the mean of red, green and blue over its painted
    pixels and the upper triangle of their covariance. planes: uint8 [>= 7, H, W] with
    premultiplied colours, a tensor or a NumPy array. NaN when the map shows no colour."""
    rgba = planes[3:7, ::2, ::2]
    if not torch.is_tensor(rgba):
        rgba = torch.from_numpy(np.array(rgba))  # a copy: the planes of a library map are read-only
    rgba = rgba.float() / 255
    painted = rgba[3] > .5
    if int(painted.sum()) < 64:
        return torch.full((9,), math.nan, device=rgba.device)
    colour = (rgba[:3][:, painted] / rgba[3][painted]).clamp(0, 1)
    rows, cols = torch.triu_indices(3, 3)
    return torch.cat((colour.mean(1), torch.cov(colour)[rows, cols]))


def repaint(planes, palette):
    """Bring the colours of a drawing to the palette of the library map whose style it was given.

    The map network is told the style of a library map, but it keeps to one palette less strictly
    than mappers do: its drawings wander through more hues than any map of the library. The linear
    map that carries the mean and the covariance of the drawn colours onto those of the library map
    takes that out and keeps the picture: what was darker stays darker. It only ever draws colours
    together. Where the library map has more colour than the drawing, the drawing keeps its own:
    spreading colours apart would turn the grain of a drawing into coloured speckles.
    planes: uint8 [9, H, W], changed in place."""
    if palette is None or not bool(torch.isfinite(palette).all()):
        return planes
    rgba = planes[3:7].float() / 255
    alpha = rgba[3]
    painted = alpha > .5
    if int(painted.sum()) < 64:
        return planes
    colour = (rgba[:3] / alpha.clamp(min=1e-3)).clamp(0, 1)
    drawn = colour[:, painted]
    mean = drawn.mean(1)
    eye = torch.eye(3, device=planes.device)
    cov = torch.cov(drawn) + 1e-5 * eye
    rows, cols = torch.triu_indices(3, 3)
    wanted = torch.zeros((3, 3), device=planes.device)
    wanted[rows, cols] = palette[3:]
    wanted = wanted + wanted.triu(1).T + 1e-5 * eye

    def root(matrix, power=.5):
        values, vectors = torch.linalg.eigh(matrix)
        return vectors @ torch.diag(values.clamp(min=1e-6) ** power) @ vectors.T

    # The optimal transport between two normal distributions, limited to never stretch.
    half, back = root(cov), root(cov, -.5)
    values, vectors = torch.linalg.eigh(back @ root(half @ wanted @ half) @ back)
    carry = vectors @ torch.diag(values.clamp(0, 1)) @ vectors.T
    moved = (carry @ (colour.flatten(1) - mean[:, None]) + palette[:3, None]).clamp(0, 1).view_as(colour)
    planes[3:6] = (moved * alpha * 255).round().to(torch.uint8)
    return planes
