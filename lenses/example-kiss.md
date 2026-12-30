# lens: kiss

Review through the KISS lens: simplicity of interface, dependencies, and
moving parts.

Look for:

- Abstractions with one caller. Inline them.
- Dependencies that could be a stdlib call or a platform feature.
- Status, badges, indicators, or labels the end user does not need.
- Configuration that could be a convention.

Every finding carries `path:line` and a verbatim snippet. End with one
paragraph: is this change simpler or more complex than the code it replaces?
If more complex, name the simplest cut that would restore simplicity.
