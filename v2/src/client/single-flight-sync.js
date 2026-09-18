export class SingleFlightSync {
  #running=false;
  #queued=false;
  constructor(fetchSnapshot, applySnapshot) {
    this.fetchSnapshot=fetchSnapshot;
    this.applySnapshot=applySnapshot;
  }
  async refresh() {
    if(this.#running){ this.#queued=true; return; }
    this.#running=true;
    try {
      do {
        this.#queued=false;
        const snapshot=await this.fetchSnapshot();
        await this.applySnapshot(snapshot);
      } while(this.#queued);
    } finally {
      this.#running=false;
    }
  }
}
