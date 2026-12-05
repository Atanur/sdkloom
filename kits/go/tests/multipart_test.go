// @requirement SDKL-HTTP-005
package sdkruntime

import (
	"regexp"
	"testing"
)

func TestMultipartEncodesFieldsAndFilesInOrder(t *testing.T) {
	form := MultipartForm{}.Field("title", "Q4 \u00fc").File("report", `q4 "final".csv`, "text/csv", []byte("a,b\r\n1,2"))
	want := "--b0undary\r\nContent-Disposition: form-data; name=\"title\"\r\n\r\nQ4 \u00fc\r\n" +
		"--b0undary\r\nContent-Disposition: form-data; name=\"report\"; filename=\"q4 %22final%22.csv\"\r\nContent-Type: text/csv\r\n\r\na,b\r\n1,2\r\n" +
		"--b0undary--\r\n"
	if got := string(form.Encode("b0undary")); got != want {
		t.Fatalf("got %q", got)
	}
}

func TestMultipartFormIsImmutableAndBoundariesAreRandom(t *testing.T) {
	empty := MultipartForm{}
	one := empty.Field("a", "1")
	if len(empty.Parts) != 0 || len(one.Parts) != 1 {
		t.Fatal(empty, one)
	}
	first := MultipartBoundary()
	if !regexp.MustCompile(`^sdkloom-[0-9a-f-]{36}$`).MatchString(first) || first == MultipartBoundary() {
		t.Fatal(first)
	}
}
