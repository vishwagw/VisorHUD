import pytest

from visorhud import State, StateError
from visorhud.sim import sample


def test_flatten_and_since():
    s = State()
    s.update({"attitude": {"roll": 5}, "heading": 90, "custom": {"grip": 1.5}})
    seq, v = s.since(-1)
    assert {k: x[0] for k, x in v.items()} == {"attitude.roll": 5, "heading.deg": 90, "custom.grip": 1.5}
    assert s.since(seq)[1] == {}
    s.update({"attitude": {"roll": 5}})  # same value, but measured again
    assert list(s.since(seq)[1]) == ["attitude.roll"]


def test_nan_becomes_no_data():
    s = State()
    s.update({"attitude": {"roll": float("nan"), "pitch": float("inf")}})
    assert s.since(-1)[1]["attitude.roll"][0] is None
    assert s.since(-1)[1]["attitude.pitch"][0] is None


def test_numpy_scalars():
    np = pytest.importorskip("numpy")
    s = State()
    s.update({"attitude": {"roll": np.float32(2.5)}, "status": {"armed": np.bool_(True)}})
    assert s.get("attitude.roll") == 2.5 and s.get("status.armed") is True


def test_late_data_never_replaces_newer():
    s = State()
    s.update({"attitude": {"roll": 1}})
    s.update({"attitude": {"roll": 99}}, age_ms=500)
    assert s.get("attitude.roll") == 1


@pytest.mark.parametrize("bad,why", [
    ({"atitude": {"roll": 1}}, "unknown group 'atitude'"),
    ({"attitude": {"rol": 1}}, "unknown field 'attitude.rol'"),
    ({"attitude": 3}, "expected an object"),
    ({"attitude": {"roll": "5"}}, "expected a number"),
    ({"status": {"armed": 1}}, "expected true or false"),
    ({"detections": [{"box": [100, 50, 20, 20]}]}, "fractions"),
    ({"detections": [{"box": [1, 2]}]}, "expected \\[x, y"),
    ({"warnings": [{"text": "x", "level": "bad"}]}, "use one of"),
    ({"warnings": "x"}, "expected a list"),
])
def test_mistakes_are_explained(bad, why):
    with pytest.raises(StateError, match=why):
        State().update(bad)


@pytest.mark.parametrize("age", [-1, float("nan"), "x", None])
def test_bad_age(age):
    with pytest.raises(StateError):
        State().update({}, age_ms=age)


def test_bad_update_changes_nothing():
    s = State()
    with pytest.raises(StateError):
        s.update({"attitude": {"roll": 1}, "oops": {}})
    assert s.get("attitude.roll") is None


@pytest.mark.parametrize("kind", ["drone", "rover"])
def test_simulator_matches_format(kind):
    for t in range(0, 2000, 7):
        State().update(sample(kind, t))
