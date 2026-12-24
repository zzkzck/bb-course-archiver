/**
 * Minimal in-memory File System Access API stand-ins for runner/state tests.
 * Supports directories, files, writable, move(), getFile() and async entries().
 */
export class FakeFileHandle {
    constructor(name, parent) {
        this.kind = "file";
        this.name = name;
        this.parent = parent;
        this.content = "";
    }

    async createWritable() {
        const self = this;
        let pending = null;
        let aborted = false;
        return {
            async write(data) {
                pending = typeof data === "string" ? data : await data.text();
            },
            async close() {
                if (!aborted) self.content = pending;
            },
            async abort() {
                aborted = true;
            },
        };
    }

    async getFile() {
        return { text: async () => this.content };
    }

    async move(destParent, newName) {
        this.parent.children.delete(this.name);
        this.parent = destParent;
        this.name = newName;
        destParent.children.set(newName, this);
    }
}

export class FakeDirHandle {
    constructor(name, parent = null) {
        this.kind = "directory";
        this.name = name;
        this.parent = parent;
        this.children = new Map();
    }

    async getDirectoryHandle(name, { create = false } = {}) {
        const existing = this.children.get(name);
        if (existing) {
            if (existing.kind !== "directory") throw new Error("TypeMismatchError");
            return existing;
        }
        if (!create) throw Object.assign(new Error("NotFound"), { name: "NotFoundError" });
        const dir = new FakeDirHandle(name, this);
        this.children.set(name, dir);
        return dir;
    }

    async getFileHandle(name, { create = false } = {}) {
        const existing = this.children.get(name);
        if (existing) {
            if (existing.kind !== "file") throw new Error("TypeMismatchError");
            return existing;
        }
        if (!create) throw Object.assign(new Error("NotFound"), { name: "NotFoundError" });
        const file = new FakeFileHandle(name, this);
        this.children.set(name, file);
        return file;
    }

    async removeEntry(name, { recursive = false } = {}) {
        const target = this.children.get(name);
        if (!target) throw Object.assign(new Error("NotFound"), { name: "NotFoundError" });
        if (target.kind === "directory" && target.children.size && !recursive) {
            throw new Error("NotEmpty");
        }
        this.children.delete(name);
    }

    async *entries() {
        for (const entry of this.children.entries()) yield entry;
    }

    fileAt(path) {
        let current = this;
        for (const segment of path.slice(0, -1)) {
            current = current.children.get(segment);
            if (!current || current.kind !== "directory") return null;
        }
        return current.children.get(path[path.length - 1]) || null;
    }
}
