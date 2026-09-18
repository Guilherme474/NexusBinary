import java.io.FileInputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.Key;
import java.security.KeyStore;
import java.security.PrivateKey;
import java.util.Base64;

public final class SignUpdate {
    private static KeyStore load(String file, char[] password) throws Exception {
        Exception last = null;
        for (String type : new String[]{"JKS", "PKCS12"}) {
            try {
                KeyStore ks = KeyStore.getInstance(type);
                try (FileInputStream in = new FileInputStream(file)) {
                    ks.load(in, password);
                }
                return ks;
            } catch (Exception e) {
                last = e;
            }
        }
        throw last;
    }

    public static void main(String[] args) throws Exception {
        if (args.length != 5) {
            throw new IllegalArgumentException("usage: SignUpdate <keystore> <password> <alias> <sha-file> <sig-file>");
        }
        char[] password = args[1].toCharArray();
        KeyStore ks = load(args[0], password);
        Key key = ks.getKey(args[2], password);
        if (!(key instanceof PrivateKey)) throw new IllegalStateException("private key unavailable");

        PrivateKey privateKey = (PrivateKey) key;
        String keyAlg = privateKey.getAlgorithm();
        String sigAlg = ("EC".equalsIgnoreCase(keyAlg) || "ECDSA".equalsIgnoreCase(keyAlg))
                ? "SHA256withECDSA" : "SHA256withRSA";

        String sha = Files.readString(Path.of(args[3]), StandardCharsets.US_ASCII).trim().toLowerCase();
        if (!sha.matches("^[a-f0-9]{64}$")) throw new IllegalArgumentException("invalid sha256");

        java.security.Signature signer = java.security.Signature.getInstance(sigAlg);
        signer.initSign(privateKey);
        signer.update(sha.getBytes(StandardCharsets.US_ASCII));
        byte[] signature = signer.sign();

        Files.writeString(Path.of(args[4]), Base64.getEncoder().encodeToString(signature), StandardCharsets.US_ASCII);
    }
}
