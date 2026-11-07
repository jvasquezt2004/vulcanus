"""Base class for gateway tools that are always visible to clients."""

from abc import ABC, abstractmethod
from typing import TYPE_CHECKING, ClassVar, get_args, get_origin

import mcp.types as types
from pydantic import BaseModel, ValidationError

from .gateway import invalid_arguments

if TYPE_CHECKING:
    from .gateway import Gateway, SessionState


class GlobalTool[Args: BaseModel](ABC):
    name: ClassVar[str]
    description: ClassVar[str]
    args_model: ClassVar[type[BaseModel]]

    def __init_subclass__(cls, **kwargs):
        super().__init_subclass__(**kwargs)
        for base in getattr(cls, "__orig_bases__", ()):
            if get_origin(base) is GlobalTool:
                cls.args_model = get_args(base)[0]

    def __init__(self, gateway: "Gateway"):
        self.gateway = gateway

    @property
    def definition(self) -> types.Tool:
        return types.Tool(name=self.name, description=self.description, input_schema=self.args_model.model_json_schema())

    async def execute(self, state: "SessionState", arguments: dict) -> types.CallToolResult:
        try:
            args = self.args_model.model_validate(arguments)
        except ValidationError as e:
            return invalid_arguments(self.name, e)
        return await self.run(state, args)

    @abstractmethod
    async def run(self, state: "SessionState", args: Args) -> types.CallToolResult: ...
