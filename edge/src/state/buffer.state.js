class BufferState {
    constructor() {
        this.tableA = 'buffer_a';
        this.tableB = 'buffer_b';
        this.activeTable = this.tableA;
        this.isReplayRunning = false;
        this.pendingReplayTable = null;
    }

    getActiveTable() {
        return this.activeTable;
    }

    getReplayCandidate() {
        return this.pendingReplayTable || this.activeTable;
    }

    startReplay() {
        if (this.isReplayRunning) {
            return false;
        }
        this.isReplayRunning = true;
        return true;
    }

    prepareReplay() {
        if (!this.isReplayRunning) {
            throw new Error('Replay has not been started.');
        }
        if (this.pendingReplayTable) {
            return this.pendingReplayTable;
        }

        this.pendingReplayTable = this.activeTable;
        this.activeTable = this.activeTable === this.tableA ? this.tableB : this.tableA;
        return this.pendingReplayTable;
    }

    completeReplay(table) {
        if (table !== this.pendingReplayTable) {
            throw new Error('Attempted to complete an unknown replay table.');
        }
        this.pendingReplayTable = null;
    }

    finishReplay() {
        this.isReplayRunning = false;
    }

    isReplayInProgress() {
        return this.isReplayRunning;
    }

    getState() {
        return {
            activeTable: this.activeTable,
            replayRunning: this.isReplayRunning,
            pendingReplayTable: this.pendingReplayTable
        };
    }
}
export default new BufferState();
