"""Finds every magnet in a picture of a fridge door, using Meta's Segment Anything 2.1 model.

The model proposes every object-like shape in the picture, including parts of magnets and
shapes that span a magnet plus some door. `pick_magnets` keeps the shapes that look like one
whole magnet each.
"""

import numpy as np
import cv2

SMALLEST_MAGNET_SHARE_OF_PICTURE = 0.0006
LARGEST_MAGNET_SHARE_OF_PICTURE = 0.05
# How much of its tightest wrapping outline a shape must fill. A magnet fills nearly all of it,
# tilted or not; two magnets together, or a magnet plus some door, leave large gaps.
LEAST_SOLIDITY_OF_A_MAGNET = 0.85
# A shape that is mostly covered by a magnet already accepted is a part of that magnet.
MOST_OVERLAP_WITH_A_MAGNET_ALREADY_FOUND = 0.15


def pick_magnets(masks: list[np.ndarray]) -> list[dict]:
    """From the model's shapes (one True/False picture each), the ones that are each one whole magnet.

    Returns, per magnet, its box as [x, y, width, height] and its outline as a list of [x, y] points.
    """
    if not masks:
        return []
    height, width = masks[0].shape
    picture_area = width * height
    candidates = []
    for mask in masks:
        size = int(mask.sum())
        if not (picture_area * SMALLEST_MAGNET_SHARE_OF_PICTURE < size < picture_area * LARGEST_MAGNET_SHARE_OF_PICTURE):
            continue
        contours, _ = cv2.findContours(mask.astype(np.uint8), cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
        hull_area = cv2.contourArea(cv2.convexHull(np.vstack(contours)))
        if size / max(hull_area, 1.0) < LEAST_SOLIDITY_OF_A_MAGNET:
            continue
        candidates.append((size, mask, max(contours, key=cv2.contourArea)))

    # Largest first, so a whole magnet is accepted before its printed picture or border.
    candidates.sort(key=lambda candidate: -candidate[0])
    already_taken = np.zeros((height, width), bool)
    magnets = []
    for size, mask, contour in candidates:
        if (mask & already_taken).sum() > MOST_OVERLAP_WITH_A_MAGNET_ALREADY_FOUND * size:
            continue
        already_taken |= mask
        x, y, box_width, box_height = cv2.boundingRect(contour)
        outline = cv2.approxPolyDP(contour, 1.5, True).reshape(-1, 2)
        magnets.append({"box": [x, y, box_width, box_height], "outline": outline.tolist()})
    return magnets


class SegmentAnything:
    """Meta's Segment Anything 2.1 (large), loaded once. Runs on the Mac's graphics chip."""

    def __init__(self) -> None:
        import torch
        from transformers import pipeline

        device = "mps" if torch.backends.mps.is_available() else "cpu"
        self.generator = pipeline("mask-generation", model="facebook/sam2.1-hiera-large", device=device)
        self.device = device

    def find_magnets(self, image) -> list[dict]:
        # Looking at the whole picture and also at zoomed-in parts of it finds the small magnets too.
        found = self.generator(
            image,
            points_per_batch=64,
            pred_iou_thresh=0.8,
            stability_score_thresh=0.88,
            crops_n_layers=1,
            points_per_crop=48,
        )
        return pick_magnets([np.asarray(mask, dtype=bool) for mask in found["masks"]])
