package app.driftdictation;

/** The live service, as SpeechLine is. Times are ms of the sound given to it. */
interface Hearing {
  void start();

  /** voice: somebody may speak in it (VoiceNet.perhaps). */
  void audio(byte[] pcm, int length, boolean voice);

  /** Asked for something else from now on (Parts.hearing's want). */
  void renew();

  void finish();

  /** Has the service write down what it has heard so far, without waiting for a pause: somebody waits for the words. */
  void hurry();

  /** What comes from now on is a line of its own. */
  void apart();

  /** ms of sound behind the last words of which it is known that nothing was said in it; -1: nobody knows. */
  long quietBehind();

  /** Up to where the words have come, in lines or not, ms; -1: nobody knows. */
  long heardTo();

  /** How long the words may take that finish() asks for, 0: they come at once. */
  long wordsTakeMs();

  void drain();

  void resume();

  void networkChanged();

  void close();

  SpeechLine.State state();

  long written();

  long length();
}
