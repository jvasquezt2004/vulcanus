import json
from pathlib import Path
from typing import Literal, get_args

from pydantic import AliasChoices, BaseModel, ConfigDict, Field, ValidationError, model_validator

from vulcanus.memory import default_path

Mode = Literal["both", "dynamic", "proxy"]
MODES = get_args(Mode)


class ServerConfig(BaseModel):
    """One MCP server to front: a local process (`command`) or a remote one (`url`)."""

    name: str = ""  # filled from the key of the config file
    command: str | None = None
    args: list[str] = Field(default_factory=list)
    env: dict[str, str] = Field(default_factory=dict)
    url: str | None = None
    headers: dict[str, str] = Field(default_factory=dict)
    disabled: bool = False
    enabled: bool = True

    @model_validator(mode="after")
    def _one_transport(self):
        if bool(self.command) == bool(self.url):
            raise ValueError(f"server {self.name!r} needs either 'command' (stdio) or 'url', not both and not neither")
        return self


class ConfigFile(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    servers: dict[str, ServerConfig] = Field(validation_alias=AliasChoices("mcpServers", "mcp_servers"))

    @model_validator(mode="before")
    @classmethod
    def _name_the_servers(cls, data):
        """Each server is called by its key, so errors can say which one is wrong."""
        if isinstance(data, dict):
            for key in ("mcpServers", "mcp_servers"):
                if isinstance(data.get(key), dict):
                    data[key] = {name: {**spec, "name": name} if isinstance(spec, dict) else spec for name, spec in data[key].items()}
        return data


class Settings(BaseModel):
    """What the command line decides."""

    config: Path | None = None  # servers to front besides the tools of this project
    mode: Mode = "both"
    top_k: int = Field(5, ge=1, le=10)
    max_loaded: int = Field(12, ge=1)
    use_embeddings: bool = True
    connect_timeout: float = Field(60.0, gt=0)
    memory_path: Path = Field(default_factory=default_path)  # the one SQLite file of the agent's long-term memory, shared by every project
    core_chars: int = Field(1500, ge=0)  # pinned and core memories written into the instructions every client reads (0 = none)
    auto_sweep: bool = False  # archive faded memories once a day on its own (reversible; nothing is ever purged without a confirmed request)


def load_servers(path: Path) -> list[ServerConfig]:
    """Read `{"mcpServers": {"name": {"command": ..., "args": [...], "env": {...}} | {"url": ..., "headers": {...}}}}`.
    Servers with `"disabled": true` (or `"enabled": false`) are skipped."""
    try:
        file = ConfigFile.model_validate(json.loads(Path(path).read_text(encoding="utf-8")))
    except (ValidationError, json.JSONDecodeError) as e:
        raise ValueError(f"{path}: {e}") from e
    return [cfg for cfg in file.servers.values() if cfg.enabled and not cfg.disabled]
