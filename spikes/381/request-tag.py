"""Patch the pinned component in the build directory, never the upstream archive."""

import sys
from pathlib import Path

path = Path(sys.argv[1])
source = path.read_text()


def replace(old, new, count=1):
    global source
    if source.count(old) != count:
        raise SystemExit("Unexpected MicroLink source, check the tag patch")
    source = source.replace(old, new)


# A failed allocation must not turn a tagged login into a personal login.
replace("static void add_hostinfo(", "static bool add_hostinfo(")
replace(
    "    if (!hostinfo) return;",
    """    if (!hostinfo) return false;
    const char *requested[] = { "tag:shrimp" };
    cJSON *tags = cJSON_CreateStringArray(requested, 1);
    if (!tags || !cJSON_IsString(cJSON_GetArrayItem(tags, 0)) ||
        !cJSON_AddItemToObject(hostinfo, "RequestTags", tags)) {
        cJSON_Delete(tags);
        cJSON_Delete(hostinfo);
        return false;
    }""",
)
replace(
    '    cJSON_AddItemToObject(root, "Hostinfo", hostinfo);',
    """    if (!cJSON_AddItemToObject(root, "Hostinfo", hostinfo)) {
        cJSON_Delete(hostinfo);
        return false;
    }
    return true;""",
)
replace(
    "    add_hostinfo(ml, root);",
    """    if (!add_hostinfo(ml, root)) {
        cJSON_Delete(root);
        return -1;
    }""",
    4,
)
path.write_text(source)
