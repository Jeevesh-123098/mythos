export const kinds = {
  story: { label: 'Short story · one document', top: 'Document' },
  novel: { label: 'Novel · chapters', top: 'Chapter' },
  volumes: { label: 'Novel · volumes and chapters', top: 'Volume', child: 'Chapter' },
  script: { label: 'Script · acts and scenes', top: 'Act', child: 'Scene' },
};
export const kindKey = story => story.volumes ? 'volumes' : story.type;
export const structure = story => kinds[kindKey(story)];
export const kindData = key => ({ type: key === 'volumes' ? 'novel' : key, volumes: key === 'volumes' });
