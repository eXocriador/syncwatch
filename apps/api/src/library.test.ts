import { describe, expect, it } from 'vitest';
import { libraryFile, mayPlaceInRoom, parseMeta } from './library.js';

const HOST = 'syncwatch.example.com';
const FILM = '/media/library/film-a/video.mp4';

describe('a library path', () => {
  it('is exactly /media/library/<slug>/<file>', () => {
    expect(libraryFile(FILM)).toEqual({ slug: 'film-a', file: 'video.mp4' });
    expect(libraryFile(`https://${HOST}${FILM}?t=3`, HOST)).toEqual({ slug: 'film-a', file: 'video.mp4' });
    expect(libraryFile('/media/library/film-a')).toBeNull();
    expect(libraryFile('/media/library/film-a/sub/video.mp4')).toBeNull();
    expect(libraryFile('/media/library/film-a/../film-b/video.mp4')).toBeNull();
    expect(libraryFile('/media/library/.hidden/video.mp4')).toBeNull();
    expect(libraryFile('/media/downloads/x/video.mp4')).toBeNull();
    expect(libraryFile('https://other.example.com/media/library/film-a/video.mp4', HOST)).toBeNull();
  });
});

describe('what a room may point at', () => {
  it('lets anyone place uploads and outside links', () => {
    expect(mayPlaceInRoom(['/uploads/3f1c.mp4', 'https://cdn.example.com/a.m3u8', null], false, HOST)).toBe(true);
    expect(mayPlaceInRoom(['https://other.example.com/media/library/film-a/video.mp4'], false, HOST)).toBe(true);
  });

  it('keeps a library file to library members, however it is spelled', () => {
    expect(mayPlaceInRoom([FILM], false, HOST)).toBe(false);
    expect(mayPlaceInRoom(['/uploads/x.mp4', FILM], false, HOST)).toBe(false);
    expect(mayPlaceInRoom([`https://${HOST}${FILM}`], false, HOST)).toBe(false);
    expect(mayPlaceInRoom(['/media//library/film-a/video.mp4'], false, HOST)).toBe(false);
    expect(mayPlaceInRoom(['/%6Dedia/library/film-a/video.mp4'], false, HOST)).toBe(false);
    expect(mayPlaceInRoom([FILM], true, HOST)).toBe(true);
  });

  it('refuses the rest of /media even to a member', () => {
    expect(mayPlaceInRoom(['/media/downloads/Old/old.mp4'], true, HOST)).toBe(false);
    expect(mayPlaceInRoom(['/media/library/film-a/sub/x.mp4'], true, HOST)).toBe(false);
  });
});

describe('meta.json', () => {
  it('needs a title and drops what it cannot read', () => {
    expect(parseMeta('{"source":"x"}')).toBeNull();
    expect(parseMeta('not json')).toBeNull();
    expect(parseMeta('{"title":"  A‮ film ","deliveredAt":"soon","durationSec":-1,"codecs":["h264","aac"]}')).toEqual({
      title: 'A film',
      source: null,
      deliveredAt: null,
      durationSec: null,
      codecs: 'h264, aac',
    });
  });
});
