import bufferless_ml


def test_package_exports_version() -> None:
    assert bufferless_ml.__version__ == "0.1.0"
