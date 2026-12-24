'use strict';

const modes = ['顺序播放', '随机播放', '单曲循环', '列表循环'];

class Queue {
  constructor() {
    this.mode = 0;
    this.select([], -1);
  }

  select(items, index) {
    this.items = items.slice();
    this.index = index;
    this.failed = new Set();
    this.remaining = [];
    this.history = [];
    this.source = null;
  }

  playQueue({items,selected},play) {
    if (!items[selected]) return false;
    this.select(items,selected);
    play();
    return true;
  }

  changeMode() {
    this.mode = (this.mode + 1) % modes.length;
    this.remaining = [];
    this.history = [];
  }

  get current() { return this.items[this.index]; }

  // 仅自然播完时重复单曲。手动切歌即使在单曲模式下也能离开。
  advance(reason) {
    const n = this.items.length;
    if (!n) return false;
    if (reason === 'failure') this.failed.add(this.index);
    else this.failed.clear();
    if (this.failed.size === n) return false;
    if (reason === 'end' && this.mode === 2) return true;

    const back = reason === 'prev';
    if (this.mode === 1) {
      if (back && this.history.length) {
        this.remaining.push(this.index);
        this.index = this.history.pop();
        return true;
      }
      if (!this.remaining.length) {
        this.remaining = this.items.map((_, i) => i);
        for (let i = n - 1; i > 0; i--) {
          const j = Math.floor(Math.random() * (i + 1));
          [this.remaining[i], this.remaining[j]] = [this.remaining[j], this.remaining[i]];
        }
        // 首轮把当前歌曲计入已播放，之后每轮都完整播放。
        if (!this.history.length) this.remaining = this.remaining.filter(i => i !== this.index);
        else if (n > 1 && this.remaining[n - 1] === this.index) {
          [this.remaining[0], this.remaining[n - 1]] = [this.remaining[n - 1], this.remaining[0]];
        }
      }
      this.history.push(this.index);
      if (this.history.length > n) this.history.shift();
      while (this.remaining.length) {
        const candidate = this.remaining.pop();
        if (!this.failed.has(candidate)) {
          this.index = candidate;
          return true;
        }
      }
      if (n === 1) return true;
      // 手动后退后，余下的随机列表可能只包含本轮失败项。
      this.index = this.items.findIndex((_, i) => !this.failed.has(i));
      return true;
    }
    if (this.mode === 0 && this.index === n - 1 && ['end','failure'].includes(reason)) return false;
    this.index = (this.index + (back ? -1 : 1) + n) % n;
    return true;
  }
}

module.exports = { Queue, modes };
