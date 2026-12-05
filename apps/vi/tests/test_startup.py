import pytest
from fastapi.testclient import TestClient

from vi_service.config import ConfigError, reset_settings
from vi_service.main import app


@pytest.mark.parametrize(
    "name",
    ["VI_SERVICE_TOKEN", "VI_KEK", "VI_ISSUER_KID", "VI_MERCHANT_KID", "VI_ISSUER_URL", "VI_AGENT_ISS"],
)
def test_missing_required_config_refuses_startup(monkeypatch, name: str) -> None:
    monkeypatch.delenv(name)
    reset_settings()
    with pytest.raises(ConfigError, match=name), TestClient(app):
        pass
