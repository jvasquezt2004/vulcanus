"""Pure-pydantic validation helpers shared by the CLI and the gateway."""

from pydantic import ValidationError


def problems(tool: str, e: ValidationError) -> str:
    """What is wrong with the arguments, one clause per field, for whoever sent them."""
    return f"Invalid arguments for {tool}: " + "; ".join(f"{'.'.join(map(str, err['loc'])) or 'arguments'}: {err['msg']}" for err in e.errors())
