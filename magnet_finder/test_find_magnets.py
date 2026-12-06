import numpy as np
from find_magnets import pick_magnets

SIZE = 400


def rectangle(x, y, width, height):
    mask = np.zeros((SIZE, SIZE), bool)
    mask[y : y + height, x : x + width] = True
    return mask


def test_keeps_each_whole_magnet_once():
    magnets = pick_magnets([rectangle(20, 20, 60, 40), rectangle(200, 200, 50, 70)])
    assert sorted(m["box"] for m in magnets) == [[20, 20, 60, 40], [200, 200, 50, 70]]


def test_drops_the_picture_printed_on_a_magnet():
    whole_magnet = rectangle(20, 20, 80, 60)
    printed_picture = rectangle(30, 30, 60, 40)
    assert [m["box"] for m in pick_magnets([printed_picture, whole_magnet])] == [[20, 20, 80, 60]]


def test_drops_a_shape_that_is_two_magnets_at_once_but_keeps_each_magnet():
    left = rectangle(20, 20, 60, 40)
    lower_right = rectangle(80, 50, 60, 60)  # touching the first one, at a different height
    both_together = left | lower_right
    boxes = sorted(m["box"] for m in pick_magnets([both_together, left, lower_right]))
    assert boxes == [[20, 20, 60, 40], [80, 50, 60, 60]]


def test_keeps_a_tilted_magnet():
    tilted = np.zeros((SIZE, SIZE), np.uint8)
    import cv2

    corners = cv2.boxPoints(((200, 200), (90, 50), 30)).astype(np.int32)
    cv2.fillPoly(tilted, [corners], 1)
    assert len(pick_magnets([tilted.astype(bool)])) == 1


def test_drops_specks_and_the_whole_door():
    speck = rectangle(5, 5, 3, 3)
    whole_door = rectangle(0, 0, SIZE, SIZE)
    assert pick_magnets([speck, whole_door]) == []
