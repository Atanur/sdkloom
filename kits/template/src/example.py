# Skeleton kit file: copy kits/template to kits/<your-language> and replace everything below.
# The source and quote are synthetic (docs.example.org) and only show the format; a real block cites a primary source
# from kits/allowed-sources.json and quotes it word for word. See kits/README.md.
#
# Metadata comes first, one tag per line; the first line that is not a tag starts the code; @end closes the block.
# Comment lines that are not tags (like these) outside a block are ignored.

# @block       example.join_path
# @summary     Joins path segments with a single slash, without doubling slashes at the joins.
# @versions    >=3.8
# @strategy    string-join
# @security    Segments are not encoded here; callers encode them before joining.
# @since-kit   0.0.0
# @source      [1] https://docs.example.org/paths
# @quote       [1] "Synthetic quote used only by the template kit."
# @retrieved   2026-12-05
# @tests       tests/test_example.py::JoinPathTests
# @requirement TEMPLATE-EXAMPLE-001
def join_path(*segments):
    """Returns `segments` joined by "/", with no empty or doubled slashes at the joins."""
    return "/".join(segment.strip("/") for segment in segments if segment.strip("/") != "")
# @end
