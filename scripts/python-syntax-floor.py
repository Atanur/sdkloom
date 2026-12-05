"""Fails if any given Python file uses syntax newer than the kit's floor (3.8).

Only the grammar is checked; running the floor interpreter is still needed for library APIs.
Usage: python3 scripts/python-syntax-floor.py <dir-or-file>...
"""

import ast
import pathlib
import sys

FLOOR = (3, 8)


def files(paths):
    for path in map(pathlib.Path, paths):
        if path.is_dir():
            yield from sorted(item for item in path.rglob("*.py") if "__pycache__" not in item.parts)
        else:
            yield path


def main():
    checked, failures = 0, []
    for path in files(sys.argv[1:]):
        checked += 1
        try:
            ast.parse(path.read_text(encoding="utf-8"), filename=str(path), feature_version=FLOOR)
        except SyntaxError as error:
            failures.append("%s:%s: not valid Python %d.%d: %s" % (path, error.lineno, FLOOR[0], FLOOR[1], error.msg))
    for failure in failures:
        print(failure)
    print("%d files parsed as Python %d.%d, %d failed" % (checked, FLOOR[0], FLOOR[1], len(failures)))
    sys.exit(1 if failures or checked == 0 else 0)


if __name__ == "__main__":
    main()
