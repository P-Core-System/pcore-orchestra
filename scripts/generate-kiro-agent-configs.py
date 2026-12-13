#!/usr/bin/env python3
"""Generate individual agent JSON configs for Kiro CLI selector."""
import os, re, json, sys

kiro_agents_dir = os.path.join(sys.argv[1], "agents")

created = 0
for root, dirs, files in os.walk(kiro_agents_dir):
    for f in files:
        if not f.endswith(".md"):
            continue
        md_path = os.path.join(root, f)
        agent_name = os.path.splitext(os.path.basename(md_path))[0]
        json_path = os.path.join(root, f"{agent_name}.json")
        if os.path.exists(json_path):
            continue
        with open(md_path) as fh:
            content = fh.read()
        fm_match = re.match(r"^---\n(.*?)\n---", content, re.DOTALL)
        if fm_match:
            fm_text = fm_match.group(1)
            fm = {}
            for line in fm_text.split("\n"):
                if ":" in line:
                    key, _, val = line.partition(":")
                    fm[key.strip()] = val.strip().strip('"').strip("'")
            agent_name = fm.get("name", agent_name)
            description = fm.get("description", "")
            tools_str = fm.get("tools", "read,write,edit,delete,shell,task,mcp,webFetch,webSearch,glob,grep,generateImage")
            tools_list = [t.strip() for t in tools_str.split(",")]
        else:
            description = f"{agent_name} agent"
            tools_list = [
    "read", "write", "edit", "delete", "shell", "task",
    "mcp", "webFetch", "webSearch", "glob", "grep", "generateImage",
    "browser", "browser_navigate", "browser_click", "browser_type",
    "browser_screenshot", "browser_extract"
]
        config = {
            "name": agent_name,
            "description": description,
            "prompt": f"You are the {agent_name} agent. {description}",
            "mcpServers": {},
            "tools": tools_list,
            "toolAliases": {},
            "allowedTools": list(tools_list),
            "resources": [],
            "hooks": [],
            "toolsSettings": {},
            "includeMcpJson": True,
        }
        with open(json_path, "w") as fh:
            json.dump(config, fh, indent=2)
            fh.write("\n")
        created += 1
print(f"  Generated {created} agent JSON configs for Kiro selector")
